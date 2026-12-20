#Requires -Version 5.1
# Native per-user shortcut adapter. Never launch the target or evaluate input.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('read','create')][string]$Mode,
    [Parameter(Mandatory)][string]$Link,
    [string]$Executable,
    [string]$Description
)
$ErrorActionPreference = 'Stop'
if (-not $Link.EndsWith('.lnk',[StringComparison]::OrdinalIgnoreCase)) { throw 'Expected .lnk path' }
if ($Mode -eq 'read' -and -not [IO.File]::Exists($Link)) { throw 'Missing shortcut.' }
$shell = New-Object -ComObject WScript.Shell
$item = $shell.CreateShortcut($Link)
if ($Mode -eq 'create') {
    if ([IO.File]::Exists($Link) -or -not [IO.File]::Exists($Executable)) { throw 'Unexpected target.' }
    $item.TargetPath = $Executable
    $item.WorkingDirectory = [IO.Path]::GetDirectoryName($Executable)
    $item.Description = $Description
    $item.Save()
} else {
    $details = @{
        target = $item.TargetPath
        cwd = $item.WorkingDirectory
        args = [string]$item.Arguments
        description = $item.Description
    } | ConvertTo-Json -Compress
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($details))
}
