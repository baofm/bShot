param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Web.Extensions -TypeDefinition @'
using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
public class ScreenshotScrollFixture : Control {
    public Bitmap Content;
    public int Offset;
    public bool Horizontal;
    public bool Delayed;
    private Timer Animation;
    private int PendingOffset;
    private bool Transition;
    public ScreenshotScrollFixture() { SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.Selectable,true); AccessibleName="Long screenshot test viewport"; TabStop=true; }
    public void Reset(bool horizontal,string directory,bool document=false,bool delayed=false) {
        if(Animation!=null)Animation.Stop();Transition=false;Delayed=delayed;
        Horizontal=horizontal;Offset=0;if(Content!=null)Content.Dispose();
        Content=new Bitmap(horizontal?1800:600,horizontal?400:1800);
        using(var g=Graphics.FromImage(Content)) {
            g.Clear(Color.White);
            var random=new Random(1701);
            if(!document)for(int y=0;y<Content.Height;y+=7)for(int x=0;x<Content.Width;x+=11) {
                using(var brush=new SolidBrush(Color.FromArgb(40+random.Next(190),40+random.Next(190),40+random.Next(190))))g.FillRectangle(brush,x,y,11,7);
            }
            using(var font=new Font("Arial",16))for(int i=0;i<(document?56:20);i++)g.DrawString("bTools capture row "+i+(document?" - Document line "+(i*137)+new string('.',i%13):""),font,Brushes.Black,horizontal?i*90:15,horizontal?20:i*(document?32:80));
        }
        Content.Save(Path.Combine(directory,horizontal?"horizontal.png":"vertical.png"),System.Drawing.Imaging.ImageFormat.Png);Invalidate();
    }
    public void ScrollTo(int offset) { Offset=Math.Max(0,Math.Min((Horizontal?Content.Width-Width:Content.Height-Height),offset));Invalidate();Update(); }
    protected override void OnPaint(PaintEventArgs e) { if(Transition)e.Graphics.Clear(Color.LightGray);else if(Content!=null)e.Graphics.DrawImageUnscaled(Content,Horizontal?-Offset:0,Horizontal?0:-Offset); }
    private void WheelTo(int offset) {
        if(!Delayed){ScrollTo(offset);return;}
        PendingOffset=offset;Transition=true;Invalidate();Update();
        if(Animation==null){Animation=new Timer();Animation.Interval=220;Animation.Tick+=(s,e)=>{Animation.Stop();Transition=false;ScrollTo(PendingOffset);};}
        Animation.Stop();Animation.Start();
    }
    protected override void OnMouseWheel(MouseEventArgs e) { WheelTo(Offset-e.Delta/120*90);base.OnMouseWheel(e); }
    protected override void OnMouseDown(MouseEventArgs e) { Focus();base.OnMouseDown(e); }
    protected override void WndProc(ref Message m) { if(m.Msg==0x20E){WheelTo(Offset+(short)((long)m.WParam>>16)/120*90);return;}base.WndProc(ref m); }
    protected override void Dispose(bool disposing){if(disposing&&Animation!=null)Animation.Dispose();base.Dispose(disposing);}
}
public class ScreenshotSnapOverlay : Form {
    public bool PassThrough;
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { var p=base.CreateParams;p.ExStyle|=0x08080080|(PassThrough?0x20:0);return p; }
    }
}
public static class ScreenshotAdvancedFixture {
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int w,int h,uint flags);
    static object Rect(Rectangle r) {return new int[]{r.X,r.Y,r.Width,r.Height};}
    public static void Run(string directory) {
        Directory.CreateDirectory(directory);SetThreadDpiAwarenessContext(new IntPtr(-4));
        var form=new Form();form.Text="bTools screenshot acceptance fixture";form.AutoScaleMode=AutoScaleMode.None;form.StartPosition=FormStartPosition.Manual;form.Bounds=new Rectangle(80,90,920,800);form.TopMost=true;
        var group=new GroupBox();group.Text="UI Automation controls";group.Bounds=new Rectangle(60,40,400,170);
        var button=new Button();button.Text="Snap this button";button.Bounds=new Rectangle(20,35,170,42);group.Controls.Add(button);
        var text=new TextBox();text.Text="Snap this text field";text.Bounds=new Rectangle(20,100,300,30);group.Controls.Add(text);form.Controls.Add(group);
        var viewport=new ScreenshotScrollFixture();viewport.Bounds=new Rectangle(80,260,600,400);form.Controls.Add(viewport);viewport.Reset(false,directory);
        ScreenshotSnapOverlay overlay=null;
        var json=new JavaScriptSerializer();var timer=new Timer();timer.Interval=60;string last="";
        form.Shown+=(s,e)=>File.WriteAllText(Path.Combine(directory,"ready.json"),json.Serialize(new { handle=form.Handle.ToInt64(),button=Rect(button.RectangleToScreen(button.ClientRectangle)),text=Rect(text.Parent.RectangleToScreen(text.Bounds)),viewport=Rect(viewport.RectangleToScreen(viewport.ClientRectangle)) }));
        timer.Tick+=(s,e)=>{
            if(File.Exists(Path.Combine(directory,"stop"))){form.Close();return;}
            var path=Path.Combine(directory,"command.json");if(!File.Exists(path))return;
            string content;try{content=File.ReadAllText(path);}catch(IOException){return;}if(content==last)return;
            try{var command=json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(content);last=content;var op=(string)command["op"];
                if(op=="reset")viewport.Reset((bool)command["horizontal"],directory,command.ContainsKey("document")&&(bool)command["document"],command.ContainsKey("delayed")&&(bool)command["delayed"]);
                if(op=="scroll")viewport.ScrollTo(Convert.ToInt32(command["offset"]));
                if(op=="activate"){form.BringToFront();form.Activate();SetWindowPos(form.Handle,new IntPtr(-1),0,0,0,0,0x43);}
                if(op=="cursor"){
                    if(command.ContainsKey("x"))SetCursorPos(Convert.ToInt32(command["x"]),Convert.ToInt32(command["y"]));
                    else{var r=viewport.RectangleToScreen(viewport.ClientRectangle);SetCursorPos(r.X+100,r.Y+100);viewport.Focus();}
                }
                if(op=="overlay"){
                    if(overlay!=null){overlay.Dispose();overlay=null;}
                    if((bool)command["enabled"]){
                        overlay=new ScreenshotSnapOverlay();overlay.PassThrough=(bool)command["passThrough"];
                        overlay.Text="bShot snap overlay fixture";overlay.FormBorderStyle=FormBorderStyle.None;
                        overlay.StartPosition=FormStartPosition.Manual;overlay.Bounds=Screen.FromControl(form).Bounds;
                        overlay.ShowInTaskbar=false;overlay.TopMost=true;overlay.BackColor=Color.Black;overlay.Opacity=0.01;
                        overlay.Show();SetWindowPos(overlay.Handle,new IntPtr(-1),0,0,0,0,0x53);
                    }
                }
                File.WriteAllText(Path.Combine(directory,"response.json"),json.Serialize(new {id=command["id"],offset=viewport.Offset,overlay=overlay==null?null:Rect(overlay.Bounds)}));
            }catch(Exception error){File.WriteAllText(Path.Combine(directory,"error.txt"),error.ToString());}
        };
        timer.Start();try{Application.Run(form);}finally{if(overlay!=null)overlay.Dispose();timer.Dispose();viewport.Content.Dispose();form.Dispose();}
    }
}
'@
[ScreenshotAdvancedFixture]::Run([IO.Path]::GetFullPath($Directory))
