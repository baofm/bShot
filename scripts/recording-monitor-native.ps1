param([int]$ProcessId,[long]$WindowHandle,[int]$X,[int]$Y,[switch]$Inspect)
$ErrorActionPreference='Stop'
Add-Type @'
using System;using System.Runtime.InteropServices;
public static class RecordingMonitor {
 [StructLayout(LayoutKind.Sequential)]public struct Point { public int x,y; }
 [DllImport("user32.dll")]public static extern IntPtr WindowFromPoint(Point point);
 [DllImport("user32.dll")]public static extern IntPtr GetAncestor(IntPtr window,uint flags);
 [DllImport("user32.dll")]public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
 [DllImport("user32.dll")]public static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
}
'@
[RecordingMonitor]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
[uint32]$actual=0
[RecordingMonitor]::GetWindowThreadProcessId([IntPtr]$WindowHandle,[ref]$actual) | Out-Null
if($actual -ne $ProcessId){throw 'Window does not belong to the isolated fixture'}
if($Inspect){
 $point=[RecordingMonitor+Point]::new();$point.x=$X;$point.y=$Y
 $hit=[RecordingMonitor]::WindowFromPoint($point)
 [uint32]$hitProcess=0
 [RecordingMonitor]::GetWindowThreadProcessId($hit,[ref]$hitProcess) | Out-Null
 @{hit=$hit.ToInt64();root=[RecordingMonitor]::GetAncestor($hit,2).ToInt64();hitProcess=$hitProcess} | ConvertTo-Json -Compress
}else{[RecordingMonitor]::SetWindowPos([IntPtr]$WindowHandle,[IntPtr](-1),$X,$Y,1100,760,0x0010) | Out-Null}
