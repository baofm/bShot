param(
  [Parameter(Mandatory=$true)][int]$ProcessId,
  [Parameter(Mandatory=$true)][long]$WindowHandle,
  [switch]$Place,
  [int]$X, [int]$Y, [int]$Width, [int]$Height
)
$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CaptureLayoutNative {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint process);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int width,int height,uint flags);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd,out Rect rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd,ref Point point);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
}
'@
[CaptureLayoutNative]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$handle=[IntPtr]$WindowHandle
[uint32]$owner=0
[CaptureLayoutNative]::GetWindowThreadProcessId($handle,[ref]$owner) | Out-Null
if($owner -ne $ProcessId) { throw 'Window does not belong to the isolated test process' }
if($Place) {
  if($Width -le 0 -or $Height -le 0) { throw 'Invalid test dimensions' }
  if(-not [CaptureLayoutNative]::SetWindowPos($handle,[IntPtr]::Zero,$X,$Y,$Width,$Height,0x0014)) { throw 'SetWindowPos failed' }
}
$rect=[CaptureLayoutNative+Rect]::new()
$point=[CaptureLayoutNative+Point]::new()
if(-not [CaptureLayoutNative]::GetClientRect($handle,[ref]$rect)) { throw 'GetClientRect failed' }
if(-not [CaptureLayoutNative]::ClientToScreen($handle,[ref]$point)) { throw 'ClientToScreen failed' }
@{bounds=@($point.X,$point.Y,($rect.Right-$rect.Left),($rect.Bottom-$rect.Top));scale=[CaptureLayoutNative]::GetDpiForWindow($handle)/96;visible=[CaptureLayoutNative]::IsWindowVisible($handle)} | ConvertTo-Json -Compress
