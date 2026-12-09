param([Parameter(Mandatory=$true)][int]$ProcessId,[Parameter(Mandatory=$true)][long]$WindowHandle)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BShotCloseTestWindow {
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
}
'@
[uint32]$targetProcess=0
[void][BShotCloseTestWindow]::GetWindowThreadProcessId([IntPtr]$WindowHandle,[ref]$targetProcess)
if ($targetProcess -ne $ProcessId) { throw 'Window does not belong to the isolated test process' }
if (-not [BShotCloseTestWindow]::PostMessage([IntPtr]$WindowHandle,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'WM_CLOSE failed' }
