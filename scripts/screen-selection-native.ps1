param(
  [ValidateSet('backdrop','capture')][string]$Action,
  [Parameter(Mandatory=$true)][string]$OutputDirectory,
  [switch]$Pattern
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing,System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class ScreenSelectionProbe {
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
}
public class ScreenSelectionBackdrop : Form {
  public bool Alternate;
  public Bitmap Pattern;
  public void CreatePattern() {
    Pattern=new Bitmap(ClientSize.Width,ClientSize.Height);
    using(var g=Graphics.FromImage(Pattern)) {
      var random=new Random(1701);
      for(int y=0;y<Pattern.Height;y+=7)for(int x=0;x<Pattern.Width;x+=11)
        using(var brush=new SolidBrush(Color.FromArgb(random.Next(256),random.Next(256),random.Next(256))))g.FillRectangle(brush,x,y,11,7);
      using(var font=new Font("Arial",16))for(int y=20;y<Pattern.Height;y+=45)
        g.DrawString("bTools screenshot startup benchmark / deterministic desktop content",font,Brushes.Black,20,y);
    }
  }
  protected override void Dispose(bool disposing) { if(disposing&&Pattern!=null)Pattern.Dispose();base.Dispose(disposing); }
  public ScreenSelectionBackdrop() {
    DoubleBuffered=true;
    AutoScaleMode=AutoScaleMode.None;
    FormBorderStyle=FormBorderStyle.None;
    StartPosition=FormStartPosition.Manual;
    ShowInTaskbar=false;
    Text="bTools screen selection test backdrop";
  }
  protected override void OnPaint(PaintEventArgs e) {
    if(Pattern!=null){e.Graphics.DrawImageUnscaled(Pattern,0,0);return;}
    using(var brush=new SolidBrush(Alternate ? Color.FromArgb(20,180,100) : Color.FromArgb(40,100,200)))
      e.Graphics.FillRectangle(brush,0,0,ClientSize.Width/2,ClientSize.Height);
    using(var brush=new SolidBrush(Alternate ? Color.FromArgb(120,60,160) : Color.FromArgb(200,80,40)))
      e.Graphics.FillRectangle(brush,ClientSize.Width/2,0,ClientSize.Width,ClientSize.Height);
  }
}
'@
[ScreenSelectionProbe]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$directory=[IO.Path]::GetFullPath($OutputDirectory)
[IO.Directory]::CreateDirectory($directory) | Out-Null
$screens=[System.Windows.Forms.Screen]::AllScreens
if($Action -eq 'backdrop') {
  $forms=@()
  $monitors=@()
  foreach($screen in $screens) {
    [ScreenSelectionProbe]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
    $form=[ScreenSelectionBackdrop]::new()
    $form.Bounds=$screen.Bounds
    if($Pattern) {$form.CreatePattern()}
    $form.Show()
    [ScreenSelectionProbe]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
    [ScreenSelectionProbe]::SetWindowPos($form.Handle,[IntPtr](-1),$screen.Bounds.X,$screen.Bounds.Y,$screen.Bounds.Width,$screen.Bounds.Height,0x10) | Out-Null
    $forms+=$form
    $monitors+=[pscustomobject]@{name=$screen.DeviceName;primary=$screen.Primary;x=$screen.Bounds.X;y=$screen.Bounds.Y;width=$screen.Bounds.Width;height=$screen.Bounds.Height;scale=[ScreenSelectionProbe]::GetDpiForWindow($form.Handle)/96.0;workArea=@($screen.WorkingArea.X,$screen.WorkingArea.Y,$screen.WorkingArea.Width,$screen.WorkingArea.Height)}
  }
  $context=[System.Windows.Forms.ApplicationContext]::new()
  $timer=[System.Windows.Forms.Timer]::new()
  $timer.Interval=100
  $timer.add_Tick({
    if(Test-Path -LiteralPath (Join-Path $directory 'stop')) {$context.ExitThread()}
    $alternate=Test-Path -LiteralPath (Join-Path $directory 'alternate')
    foreach($form in $forms) {if($form.Alternate -ne $alternate) {$form.Alternate=$alternate;$form.Invalidate()}}
  })
  $timer.Start()
  [IO.File]::WriteAllText((Join-Path $directory 'ready.json'),(ConvertTo-Json -InputObject $monitors),[Text.UTF8Encoding]::new($false))
  try {[System.Windows.Forms.Application]::Run($context)}
  finally {$timer.Dispose();foreach($form in $forms){$form.Dispose()};$context.Dispose()}
  exit
}
$captures=@()
for($index=0;$index -lt $screens.Count;$index++) {
  $bounds=$screens[$index].Bounds
  $bitmap=[System.Drawing.Bitmap]::new($bounds.Width,$bounds.Height)
  $graphics=[System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen($bounds.X,$bounds.Y,0,0,$bitmap.Size)
    $path=Join-Path $directory "screen-$index.png"
    $bitmap.Save($path,[System.Drawing.Imaging.ImageFormat]::Png)
    $samples=@()
    foreach($fraction in @(0.25,0.75)) {
      $pixel=$bitmap.GetPixel([int]($bounds.Width*$fraction),[int]($bounds.Height*0.65))
      $samples+=,@([int]$pixel.R,[int]$pixel.G,[int]$pixel.B)
    }
    $captures+=[pscustomobject]@{name=$screens[$index].DeviceName;x=$bounds.X;y=$bounds.Y;width=$bounds.Width;height=$bounds.Height;samples=$samples;path=$path}
  } finally {$graphics.Dispose();$bitmap.Dispose()}
}
ConvertTo-Json -InputObject $captures -Depth 4 -Compress
