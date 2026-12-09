$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BToolsReservedTestShortcut {
  [DllImport("user32.dll",SetLastError=true)] public static extern bool RegisterHotKey(IntPtr window,int id,uint modifiers,uint key);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr window,int id);
}
'@
if (-not [BToolsReservedTestShortcut]::RegisterHotKey([IntPtr]::Zero,1,0x4007,0x78)) { throw 'Cannot reserve the isolated Ctrl+Alt+Shift+F9 test shortcut' }
try {
  [Console]::WriteLine('READY')
  [Console]::Out.Flush()
  [void][Console]::ReadLine()
} finally { [void][BToolsReservedTestShortcut]::UnregisterHotKey([IntPtr]::Zero,1) }
