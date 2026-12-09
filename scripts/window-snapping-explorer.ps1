param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class SnappingExplorer {
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
}
'@
[SnappingExplorer]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$Directory=[IO.Path]::GetFullPath($Directory)
$folder=Join-Path $Directory 'files'
[IO.Directory]::CreateDirectory($folder) | Out-Null
[IO.File]::WriteAllText((Join-Path $folder 'snap-target.txt'),'Screenshot element selection fixture')
$shell=New-Object -ComObject Shell.Application
$before=@($shell.Windows() | ForEach-Object { $_.HWND })
$shell.Explore($folder)
$window=$null
try {
    $deadline=[DateTime]::UtcNow.AddSeconds(15)
    while($null -eq $window -and [DateTime]::UtcNow -lt $deadline) {
        foreach($candidate in $shell.Windows()) {
            try { if($candidate.Document.Folder.Self.Path -eq $folder -and $before -notcontains $candidate.HWND) { $window=$candidate; break } } catch {}
        }
        if($null -eq $window) { Start-Sleep -Milliseconds 100 }
    }
    if($null -eq $window) { throw 'Dedicated Explorer test window did not open' }
    $handle=[IntPtr]$window.HWND
    [SnappingExplorer]::SetWindowPos($handle,[IntPtr](-1),120,100,1100,800,0x40) | Out-Null
    [SnappingExplorer]::SetForegroundWindow($handle) | Out-Null
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($handle)
    $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::ListItem)
    $item=$null
    while($null -eq $item -and [DateTime]::UtcNow -lt $deadline) {
        foreach($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
            if($element.Current.Name -like 'snap-target*' -and -not $element.Current.IsOffscreen) { $item=$element; break }
        }
        if($null -eq $item) { Start-Sleep -Milliseconds 100 }
    }
    if($null -eq $item) { throw 'Explorer test item was not exposed through UI Automation' }
    # Explorer can restore its saved placement during initial folder loading.
    [SnappingExplorer]::SetWindowPos($handle,[IntPtr](-1),120,100,1100,800,0x40) | Out-Null
    [SnappingExplorer]::SetForegroundWindow($handle) | Out-Null
    Start-Sleep -Milliseconds 200
    $bounds=$item.Current.BoundingRectangle
    $point=@([int]($bounds.X+[Math]::Min(80,$bounds.Width/2)),[int]($bounds.Y+$bounds.Height/2))
    [SnappingExplorer]::SetCursorPos($point[0],$point[1]) | Out-Null
    $r=$bounds
    # A details-view row contains individual filename/date/type controls.
    # Assert against the smallest exposed control under the cursor, not the row.
    foreach($child in $item.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Automation]::ControlViewCondition)) {
        $candidate=$child.Current.BoundingRectangle
        if(-not $child.Current.IsOffscreen -and $candidate.Width -gt 0 -and $candidate.Height -gt 0 -and
           $candidate.Contains($point[0],$point[1]) -and $candidate.Width*$candidate.Height -lt $r.Width*$r.Height) { $r=$candidate }
    }
    $ready=@{handle=$handle.ToInt64();point=$point;item=@([int]$r.X,[int]$r.Y,[int]$r.Width,[int]$r.Height)}
    [IO.File]::WriteAllText((Join-Path $Directory 'ready.json'),($ready|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
    while(-not (Test-Path -LiteralPath (Join-Path $Directory 'stop'))) { Start-Sleep -Milliseconds 100 }
} finally {
    if($null -ne $window) { $window.Quit() }
}
