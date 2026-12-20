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
# Use the Unicode shell interface even when the Windows system code page
# cannot represent the profile name. Read the saved link without resolving it.
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

[ComImport, Guid("000214F9-0000-0000-C000-000000000046"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size, IntPtr find, uint flags);
    void GetIDList(out IntPtr id);
    void SetIDList(IntPtr id);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetHotkey(out ushort value);
    void SetHotkey(ushort value);
    void GetShowCmd(out int value);
    void SetShowCmd(int value);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string text, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
    void Resolve(IntPtr owner, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
}

public static class WeaveShortcut {
    static IShellLinkW NewLink() {
        Guid id = new Guid("00021401-0000-0000-C000-000000000046");
        return (IShellLinkW)Activator.CreateInstance(Type.GetTypeFromCLSID(id, true));
    }
    public static void Write(string file, string exe, string description) {
        IShellLinkW link = NewLink();
        try {
            link.SetPath(exe);
            link.SetWorkingDirectory(Path.GetDirectoryName(exe));
            link.SetDescription(description);
            ((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Save(file, true);
        } finally { Marshal.FinalReleaseComObject(link); }
    }
    public static string[] Read(string file) {
        IShellLinkW link = NewLink();
        try {
            ((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Load(file, 0);
            const int size = 32768;
            StringBuilder path = new StringBuilder(size), cwd = new StringBuilder(size);
            StringBuilder arguments = new StringBuilder(size), description = new StringBuilder(size);
            link.GetPath(path, size, IntPtr.Zero, 0);
            link.GetWorkingDirectory(cwd, size);
            link.GetArguments(arguments, size);
            link.GetDescription(description, size);
            return new string[] { path.ToString(), cwd.ToString(), arguments.ToString(), description.ToString() };
        } finally { Marshal.FinalReleaseComObject(link); }
    }
}
'@
if ($Mode -eq 'create') {
    if ([IO.File]::Exists($Link) -or -not [IO.File]::Exists($Executable)) { throw 'Unexpected target.' }
    [WeaveShortcut]::Write($Link, $Executable, $Description)
} else {
    $fields = [WeaveShortcut]::Read($Link)
    $details = @{
        target = $fields[0]
        cwd = $fields[1]
        args = $fields[2]
        description = $fields[3]
    } | ConvertTo-Json -Compress
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($details))
}
