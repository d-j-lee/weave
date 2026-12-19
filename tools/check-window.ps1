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
try {
    $extract = Join-Path $root 'unpacked'
    [IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $Archive).Path, $extract)
    $exe = Join-Path $extract 'Weave\Weave.exe'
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
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Weave document title did not appear.' }
    } until ($child.MainWindowHandle -ne [IntPtr]::Zero -and $child.MainWindowTitle -eq 'Weave · Claude Code')
    if (-not $child.Responding) { throw 'The packaged window is unresponsive.' }
    if (-not $child.CloseMainWindow() -or -not $child.WaitForExit(15000) -or $child.ExitCode -ne 0) {
        throw 'The packaged window did not shut down cleanly.'
    }
    Write-Output 'PASS packaged Weave.exe opened its document and exited cleanly.'
} finally {
    if ($null -ne $child) {
        if (-not $child.HasExited) { $child.Kill($true); [void]$child.WaitForExit(5000) }
        $child.Dispose()
    }
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        try { Remove-Item -LiteralPath $root -Recurse -Force; break }
        catch { if ($attempt -eq 5) { throw }; Start-Sleep -Milliseconds 400 }
    }
}
