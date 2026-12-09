param([Parameter(Mandatory=$true)][int]$ProcessId,[Parameter(Mandatory=$true)][long]$WindowHandle,[ValidateRange(10,12)][int]$FunctionKey)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BShotHotkeyTest {
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
  [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count, Input[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] struct Keyboard { public ushort key,scan; public uint flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit,Size=32)] struct InputUnion { [FieldOffset(0)] public Keyboard keyboard; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public InputUnion data; }
  public static void Send(ushort key) {
    ushort[] keys={0x11,0x12,0x10,key,key,0x10,0x12,0x11}; var inputs=new Input[keys.Length];
    for(int i=0;i<keys.Length;i++){inputs[i].type=1;inputs[i].data.keyboard.key=keys[i];inputs[i].data.keyboard.flags=i>=4?2u:0u;}
    if(SendInput((uint)inputs.Length,inputs,Marshal.SizeOf(typeof(Input)))!=inputs.Length)throw new InvalidOperationException("SendInput failed");
  }
}
'@
[uint32]$targetProcess=0
[void][BShotHotkeyTest]::GetWindowThreadProcessId([IntPtr]$WindowHandle,[ref]$targetProcess)
if ($targetProcess -ne $ProcessId) { throw 'Window does not belong to the isolated test process' }
[BShotHotkeyTest]::Send([uint16](0x6F+$FunctionKey))
