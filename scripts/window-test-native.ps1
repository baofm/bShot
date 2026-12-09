param([Parameter(Mandatory=$true)][int]$ProcessId,[ValidateSet('show-main','hide-main','minimize-main','restore-main','list','ctrl-d','select-file','accept-file','accept-folder','inspect-file','dismiss-message')][string]$Action='list',[string]$FilePath,[string]$DialogTitle,[ValidateRange(10,12)][int]$FunctionKey=12)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class BToolsTestWindows {
    public delegate bool Callback(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] public static extern bool EnumWindows(Callback callback, IntPtr state);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent,Callback callback,IntPtr state);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd,StringBuilder text,int size);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int size);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd,int command);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr dialog,int id);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window,uint command);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hwnd,uint message,IntPtr parameter,string text);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hwnd,uint message,IntPtr parameter,StringBuilder text);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd,uint message,IntPtr first,IntPtr second);
    [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, Input[] inputs, int size);
    [StructLayout(LayoutKind.Sequential)] public struct Keyboard { public ushort key, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit, Size=32)] public struct InputUnion { [FieldOffset(0)] public Keyboard keyboard; }
    [StructLayout(LayoutKind.Sequential)] public struct Input { public uint type; public InputUnion data; }
    public static void DetachShortcut(uint process) {
        uint foreground; GetWindowThreadProcessId(GetForegroundWindow(),out foreground);
        if(foreground!=process) throw new InvalidOperationException("Foreground window does not belong to isolated test process");
        var inputs=new Input[4];
        ushort[] keys={0x11,0x44,0x44,0x11};
        for(var i=0;i<4;i++) { inputs[i].type=1; inputs[i].data.keyboard.key=keys[i]; inputs[i].data.keyboard.flags=i>=2 ? 2u : 0u; }
        if(SendInput(4,inputs,Marshal.SizeOf(typeof(Input)))!=4) throw new InvalidOperationException("SendInput failed");
    }
    public static void LauncherShortcut(ushort key) {
        ushort[] keys={0x11,0x12,0x10,key,key,0x10,0x12,0x11};
        var inputs=new Input[keys.Length];
        for(var i=0;i<keys.Length;i++) { inputs[i].type=1; inputs[i].data.keyboard.key=keys[i]; inputs[i].data.keyboard.flags=i>=4 ? 2u : 0u; }
        if(SendInput((uint)inputs.Length,inputs,Marshal.SizeOf(typeof(Input)))!=inputs.Length) throw new InvalidOperationException("SendInput failed");
    }
    public static Dictionary<long,string> List(uint process) {
        var result=new Dictionary<long,string>();
        EnumWindows((hwnd,state)=>{uint id;GetWindowThreadProcessId(hwnd,out id);if(id==process){var text=new StringBuilder(512);GetWindowText(hwnd,text,512);result[hwnd.ToInt64()]=text.ToString();}return true;},IntPtr.Zero);
        return result;
    }
    public static IntPtr FilenameEdit(IntPtr dialog) {
        var fields=new List<IntPtr>();
        EnumChildWindows(dialog,(hwnd,state)=>{var type=new StringBuilder(128);GetClassName(hwnd,type,128);int id=GetDlgCtrlID(hwnd);if(type.ToString()=="Edit"&&(id==1001||id==1148))fields.Add(hwnd);return true;},IntPtr.Zero);
        return fields.Count==1 ? fields[0] : IntPtr.Zero;
    }
    public static IntPtr MessageButton(IntPtr dialog) {
        var buttons=new List<IntPtr>();
        EnumChildWindows(dialog,(hwnd,state)=>{var type=new StringBuilder(128);GetClassName(hwnd,type,128);if(type.ToString()=="Button")buttons.Add(hwnd);return true;},IntPtr.Zero);
        return buttons.Count==1 ? buttons[0] : IntPtr.Zero;
    }
}
'@
$windows=[BToolsTestWindows]::List([uint32]$ProcessId)
if ($Action -eq 'list') { $windows.GetEnumerator() | ForEach-Object { [pscustomobject]@{Handle=$_.Key;Title=$_.Value;Visible=[BToolsTestWindows]::IsWindowVisible([IntPtr]$_.Key);Foreground=([BToolsTestWindows]::GetForegroundWindow().ToInt64() -eq $_.Key)} } | ConvertTo-Json; exit }
if ($Action -eq 'ctrl-d') { [BToolsTestWindows]::DetachShortcut([uint32]$ProcessId); exit }
if ($Action -eq 'dismiss-message') {
    $dialog=@($windows.GetEnumerator() | Where-Object { $_.Value -eq $DialogTitle })
    if ($dialog.Count -ne 1) { exit 2 }
    $messageHandle=[IntPtr]$dialog[0].Key
    $messageButton=[BToolsTestWindows]::MessageButton($messageHandle)
    if ($messageButton -eq [IntPtr]::Zero) { exit 2 }
    [pscustomobject]@{handle=$messageHandle.ToInt64().ToString();owner=[BToolsTestWindows]::GetWindow($messageHandle,4).ToInt64().ToString()} | ConvertTo-Json -Compress
    [BToolsTestWindows]::PostMessage($messageButton,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null
    exit
}
if ($Action -in @('select-file','accept-file','accept-folder','inspect-file')) {
    $dialog=@($windows.GetEnumerator() | Where-Object { $_.Value -eq $DialogTitle -and [BToolsTestWindows]::IsWindowVisible([IntPtr]$_.Key) })
    if ($dialog.Count -ne 1) { Write-Output 'DIALOG_NOT_FOUND'; exit 2 }
    $editHandle=[BToolsTestWindows]::FilenameEdit([IntPtr]$dialog[0].Key)
    if ($editHandle -eq [IntPtr]::Zero -and $Action -ne 'accept-folder') { Write-Output 'DIALOG_NOT_READY'; exit 2 }
    if ($Action -eq 'inspect-file') {
        $text=[Text.StringBuilder]::new(1024)
        [BToolsTestWindows]::SendMessage($editHandle,0x000D,[IntPtr]1024,$text) | Out-Null
        [pscustomobject]@{handle=$dialog[0].Key;filename=$text.ToString()} | ConvertTo-Json -Compress
        exit
    }
    if ($Action -eq 'select-file') { [BToolsTestWindows]::SendMessage($editHandle,0x000C,[IntPtr]::Zero,$FilePath) | Out-Null }
    $buttonHandle=[BToolsTestWindows]::GetDlgItem([IntPtr]$dialog[0].Key,1)
    if ($buttonHandle -eq [IntPtr]::Zero) { throw 'Dialog submit button has no native HWND' }
    [BToolsTestWindows]::PostMessage($buttonHandle,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null
    exit
}
if ($Action -in @('hide-main','minimize-main','restore-main')) {
    $owner=@($windows.GetEnumerator() | Where-Object { $_.Value -match '^bShot \u00b7 ' })
    if ($owner.Count -ne 1) { throw "未找到此测试进程的唯一主窗口：$ProcessId" }
    $message=if ($Action -eq 'hide-main') { 0x0010 } else { 0x0112 }
    $command=if ($Action -eq 'minimize-main') { 0xF020 } elseif ($Action -eq 'restore-main') { 0xF120 } else { 0 }
    if (-not [BToolsTestWindows]::PostMessage([IntPtr]$owner[0].Key,$message,[IntPtr]$command,[IntPtr]::Zero)) { throw 'Failed to post main window message' }
    exit
}
$main=@($windows.GetEnumerator() | Where-Object { $_.Value -eq 'bTools' })
if ($main.Count -ne 1) { throw "未找到此测试进程的唯一主窗口：$ProcessId" }
$mainHandle=[IntPtr]$main[0].Key
if (-not [BToolsTestWindows]::IsWindowVisible($mainHandle)) {
    # Enter through the test host's registered shortcut so Tao's cached visibility stays consistent.
    [BToolsTestWindows]::LauncherShortcut([uint16](0x6F+$FunctionKey))
    $deadline=[DateTime]::UtcNow.AddSeconds(3)
    while (-not [BToolsTestWindows]::IsWindowVisible($mainHandle) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 40 }
    if (-not [BToolsTestWindows]::IsWindowVisible($mainHandle)) { throw 'Test launcher shortcut did not show its window' }
}
[BToolsTestWindows]::SetForegroundWindow($mainHandle) | Out-Null
