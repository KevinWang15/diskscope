[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$TargetPath
)

$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Runtime.InteropServices;

public static class PackageLockOwner
{
    const int MoreData = 234;
    const int SessionKeyLength = 32;

    [StructLayout(LayoutKind.Sequential)]
    public struct RM_UNIQUE_PROCESS
    {
        public int ProcessId;
        public System.Runtime.InteropServices.ComTypes.FILETIME StartTime;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct RM_PROCESS_INFO
    {
        public RM_UNIQUE_PROCESS Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string ApplicationName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string ServiceName;
        public int ApplicationType;
        public uint ApplicationStatus;
        public uint TerminalSessionId;
        [MarshalAs(UnmanagedType.Bool)]
        public bool Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmStartSession(out uint session, int flags, string key);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint session, uint fileCount, string[] files,
        uint applicationCount, IntPtr applications, uint serviceCount, string[] services);

    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint session, out uint needed, ref uint count,
        [In, Out] RM_PROCESS_INFO[] processes, ref uint rebootReasons);

    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint session);

    public static RM_PROCESS_INFO[] Query(string path)
    {
        uint session;
        string key = Guid.NewGuid().ToString("N").Substring(0, SessionKeyLength);
        int result = RmStartSession(out session, 0, key);
        if (result != 0) throw new System.ComponentModel.Win32Exception(result);
        try
        {
            result = RmRegisterResources(session, 1, new[] { path }, 0, IntPtr.Zero, 0, null);
            if (result != 0) throw new System.ComponentModel.Win32Exception(result);
            uint needed = 0, count = 0, reasons = 0;
            result = RmGetList(session, out needed, ref count, null, ref reasons);
            if (result == 0) return new RM_PROCESS_INFO[0];
            if (result != MoreData) throw new System.ComponentModel.Win32Exception(result);
            var processes = new RM_PROCESS_INFO[needed];
            count = needed;
            result = RmGetList(session, out needed, ref count, processes, ref reasons);
            if (result != 0) throw new System.ComponentModel.Win32Exception(result);
            if (count == processes.Length) return processes;
            var trimmed = new RM_PROCESS_INFO[count];
            Array.Copy(processes, trimmed, count);
            return trimmed;
        }
        finally
        {
            RmEndSession(session);
        }
    }
}
'@

Add-Type -TypeDefinition $source
$resolvedPath = (Resolve-Path -LiteralPath $TargetPath).Path
$owners = [PackageLockOwner]::Query($resolvedPath)
if ($owners.Count -eq 0) {
    Write-Output "No Restart Manager lock owner was reported."
} else {
    foreach ($owner in $owners) {
        $process = Get-Process -Id $owner.Process.ProcessId -ErrorAction SilentlyContinue
        [PSCustomObject]@{
            Id = $owner.Process.ProcessId
            ProcessName = $process.ProcessName
            Application = $owner.ApplicationName
            Path = $process.Path
        }
    }
}
