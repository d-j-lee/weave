# Launch the exact archive built by Windows CI in a fresh profile. No app test hooks.
#Requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$Archive
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Windows x64 is required.' }
$root = Join-Path ([IO.Path]::GetTempPath()) ("Weave 패키지 " + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
$child = $null
# Windows Server runners default to RemoteSigned, Windows 11 clients to Restricted.
# Child PowerShell processes inherit this process-scope value, as on a fresh client.
$previousPolicy = $env:PSExecutionPolicyPreference
$env:PSExecutionPolicyPreference = 'Restricted'
try {
    $extract = Join-Path $root 'unpacked'
    [IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $Archive).Path, $extract)
    $test = Join-Path $PSScriptRoot 'installer/verify-installed.cjs'
    $encoded = & node.exe $test prepare $root
    if ($LASTEXITCODE -ne 0) { throw 'Setup verification failed.' }
    $exe = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))
    if (-not [IO.File]::Exists($exe)) { throw 'The verified installed executable is missing.' }
    Write-Output 'PASS isolated user installation, Start Menu shortcut, upgrade, rollback and package verification.'
    # Wait for the document title, not Electron's initial window caption.
    # The session desk is what opens. With a session running on this PC its name leads the title.
    $page = Join-Path $extract 'Weave\resources\app\src\desk\ui\index.html'
    $markup = [IO.File]::ReadAllText($page, [Text.Encoding]::UTF8)
    $titleMatch = [regex]::Match($markup, '(?i)<title>([^<]+)</title>')
    $expectedTitle = [Net.WebUtility]::HtmlDecode($titleMatch.Groups[1].Value).Trim()
    if ($expectedTitle -cnotmatch '^Weave · \S') { throw 'Missing Weave document title in package.' }
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.WorkingDirectory = Split-Path -Parent $exe
    $info.UseShellExecute = $false
    $info.ArgumentList.Add("--user-data-dir=$(Join-Path $root 'profile')")
    $child = [Diagnostics.Process]::Start($info)
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        Start-Sleep -Milliseconds 250
        $child.Refresh()
        if ($child.HasExited) { throw "Closed during startup with code $($child.ExitCode)" }
        if ([DateTime]::UtcNow -gt $deadline) { throw "Expected document title did not appear: $expectedTitle" }
    } until ($child.MainWindowHandle -ne [IntPtr]::Zero -and ($child.MainWindowTitle -ceq $expectedTitle -or $child.MainWindowTitle -clike '* · Weave'))
    if (-not $child.Responding) { throw 'The packaged window is unresponsive.' }
    & node.exe $test busy $root
    if ($LASTEXITCODE -ne 0) { throw 'Running instance protection failed.' }
    if (-not $child.CloseMainWindow()) { throw 'The package rejected the window close request.' }
    if (-not $child.WaitForExit(15000)) { throw 'Window did not exit within 15 seconds of close.' }
    if ($child.ExitCode -ne 0) { throw "Package exited with code $($child.ExitCode) after close." }
    Write-Output 'PASS packaged Weave.exe opened its document and exited cleanly.'
    & node.exe $test remove $root
    if ($LASTEXITCODE -ne 0) { throw 'Removal or profile preservation failed.' }
    Write-Output 'PASS refused to remove a running app, then removed the package and preserved profile data.'
} finally {
    $env:PSExecutionPolicyPreference = $previousPolicy
    if ($null -ne $child) {
        if (-not $child.HasExited) { $child.Kill($true); [void]$child.WaitForExit(5000) }
        $child.Dispose()
    }
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        try { Remove-Item -LiteralPath $root -Recurse -Force; break }
        catch { if ($attempt -eq 5) { throw }; Start-Sleep -Milliseconds 400 }
    }
}
