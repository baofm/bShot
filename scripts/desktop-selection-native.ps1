param(
  [ValidateSet('prepare','cursor','restore')][string]$Action,
  [Parameter(Mandatory=$true)][string]$StatePath,
  [int]$X,
  [int]$Y
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class DesktopSelectionNative {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
[DesktopSelectionNative]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
if($Action -eq 'cursor') { [DesktopSelectionNative]::SetCursorPos($X,$Y) | Out-Null; exit }
$shell=New-Object -ComObject Shell.Application
if($Action -eq 'prepare') {
  if(Test-Path -LiteralPath $StatePath) { throw 'Refusing to overwrite desktop restoration state' }
  $point=New-Object DesktopSelectionNative+Point
  [DesktopSelectionNative]::GetCursorPos([ref]$point) | Out-Null
  $screens=@([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { ,@($_.Bounds.X,$_.Bounds.Y,$_.Bounds.Width,$_.Bounds.Height) })
  $state=@{cursor=@($point.X,$point.Y);screens=$screens}
  [IO.File]::WriteAllText($StatePath,($state|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
  $shell.MinimizeAll()
  $state | ConvertTo-Json -Depth 5 -Compress
} else {
  $state=Get-Content -LiteralPath $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json
  $shell.UndoMinimizeAll()
  [DesktopSelectionNative]::SetCursorPos($state.cursor[0],$state.cursor[1]) | Out-Null
}
