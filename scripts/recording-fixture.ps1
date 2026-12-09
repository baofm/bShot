param([string]$Directory,[int]$X=150,[int]$Y=130)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Web.Extensions @'
using System;using System.IO;using System.Drawing;using System.Windows.Forms;using System.Diagnostics;using System.Runtime.InteropServices;using System.Web.Script.Serialization;
public class RecordingFixture:Form {
  [DllImport("user32.dll")]static extern IntPtr SetThreadDpiAwarenessContext(IntPtr x);
  string directory;Timer timer;Stopwatch clock=Stopwatch.StartNew();string phase="A";int clicks=0;TextBox input;
  public RecordingFixture(string dir,int x,int y){directory=dir;SetThreadDpiAwarenessContext(new IntPtr(-4));Text="bShot recording test fixture";AutoScaleMode=AutoScaleMode.None;StartPosition=FormStartPosition.Manual;Bounds=new Rectangle(x,y,1100,760);DoubleBuffered=true;TopMost=false;
    input=new TextBox{Bounds=new Rectangle(45,520,680,40),Font=new Font("Segoe UI",18),Text="Type here to test keyboard overlay"};Controls.Add(input);
    var button=new Button{Bounds=new Rectangle(760,520,200,44),Text="Test click"};button.Click+=(s,e)=>{clicks++;Invalidate();};Controls.Add(button);
    timer=new Timer{Interval=40};timer.Tick+=(s,e)=>{if(File.Exists(Path.Combine(directory,"stop"))){Close();return;}var p=Path.Combine(directory,"phase");if(File.Exists(p)){try{phase=File.ReadAllText(p).Trim();}catch{}}Invalidate();};timer.Start();
    Shown+=(s,e)=>{var r=RectangleToScreen(ClientRectangle);File.WriteAllText(Path.Combine(directory,"fixture.json"),new JavaScriptSerializer().Serialize(new{pid=Process.GetCurrentProcess().Id,handle=Handle.ToInt64(),x=r.X,y=r.Y,width=r.Width,height=r.Height}));};
  }
  protected override void OnPaint(PaintEventArgs e){base.OnPaint(e);var g=e.Graphics;g.Clear(Color.FromArgb(25,30,44));using(var font=new Font("Segoe UI",25))g.DrawString("bShot screen recording test",font,Brushes.White,40,30);using(var font=new Font("Consolas",20))g.DrawString("Time "+clock.Elapsed.TotalSeconds.ToString("F1")+" s   Phase "+phase+"   Clicks "+clicks,font,Brushes.White,40,90);
    var color=phase=="A"?Color.FromArgb(35,120,220):phase=="B"?Color.FromArgb(225,65,70):Color.FromArgb(35,180,105);using(var b=new SolidBrush(color))g.FillRectangle(b,40,150,960,290);
    int x=60+(int)(clock.Elapsed.TotalMilliseconds/5)%860;g.FillEllipse(Brushes.White,x,240,70,70);using(var font=new Font("Segoe UI",14))g.DrawString("Continuous animation / mouse / keyboard / pause marker",font,Brushes.White,45,460);
  }
  protected override void Dispose(bool disposing){if(disposing)timer.Dispose();base.Dispose(disposing);}
}
public static class RecordingTest { public static void Run(string directory,int x,int y){Directory.CreateDirectory(directory);Application.Run(new RecordingFixture(directory,x,y));}}
'@
[RecordingTest]::Run($Directory,$X,$Y)
