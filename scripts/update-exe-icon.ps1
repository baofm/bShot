param(
  [Parameter(Mandatory=$true)][string]$Executable,
  [Parameter(Mandatory=$true)][string]$Icon,
  [Parameter(Mandatory=$true)][string]$Artifacts
)
$ErrorActionPreference = 'Stop'
$exePath = (Resolve-Path -LiteralPath $Executable).Path
$iconPath = (Resolve-Path -LiteralPath $Icon).Path
New-Item -ItemType Directory -Force -Path $Artifacts | Out-Null
$reportDirectory = (Resolve-Path -LiteralPath $Artifacts).Path

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
public static class BShotExeIcon {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool FreeLibrary(IntPtr module);
  [DllImport("kernel32.dll", EntryPoint="FindResourceW", SetLastError=true)] static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint SizeofResource(IntPtr module, IntPtr resource);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr LockResource(IntPtr resource);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct ShellInfo {
    public IntPtr Icon; public int Index; public uint Attributes;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string Name;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=80)] public string Type;
  }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SHGetFileInfo(string path, uint attributes, ref ShellInfo info, uint size, uint flags);
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern void SHUpdateImageW(string path, int index, uint flags, int imageIndex);
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern void SHChangeNotify(int change, uint flags, string first, IntPtr second);

  static byte[] Resource(IntPtr module, int type, int id) {
    var resource = FindResource(module, (IntPtr)id, (IntPtr)type);
    if (resource == IntPtr.Zero) throw new InvalidDataException("Missing EXE icon resource: " + type + "/" + id);
    var size = checked((int)SizeofResource(module, resource));
    var data = LockResource(LoadResource(module, resource));
    if (data == IntPtr.Zero || size == 0) throw new InvalidDataException("Cannot read EXE icon resource");
    var bytes = new byte[size]; Marshal.Copy(data, bytes, 0, size); return bytes;
  }
  public static int[] Verify(string executable, string source, string preview) {
    var ico = File.ReadAllBytes(source);
    if (ico.Length < 6 || BitConverter.ToUInt16(ico, 0) != 0 || BitConverter.ToUInt16(ico, 2) != 1) throw new InvalidDataException("Invalid ICO header");
    var count = BitConverter.ToUInt16(ico, 4);
    if (count == 0 || ico.Length < 6 + count * 16) throw new InvalidDataException("Invalid ICO entries");
    // Read resources directly, without executing the EXE or consulting Explorer's cache.
    var module = LoadLibraryEx(executable, IntPtr.Zero, 0x22);
    if (module == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
    try {
      var group = Resource(module, 14, 32512); // Tauri's application icon group.
      if (group.Length < 6 + count * 14 || BitConverter.ToUInt16(group, 4) != count) throw new InvalidDataException("EXE and ICO frame counts differ");
      var widths = new int[count];
      for (int i = 0; i < count; i++) {
        int input = 6 + i * 16, output = 6 + i * 14;
        int size = checked((int)BitConverter.ToUInt32(ico, input + 8));
        int offset = checked((int)BitConverter.ToUInt32(ico, input + 12));
        if (offset < 0 || size < 0 || (long)offset + size > ico.Length) throw new InvalidDataException("ICO frame outside file bounds");
        var embedded = Resource(module, 3, BitConverter.ToUInt16(group, output + 12));
        if (!embedded.SequenceEqual(ico.Skip(offset).Take(size))) throw new InvalidDataException("EXE contains a different icon at frame " + i);
        widths[i] = ico[input] == 0 ? 256 : ico[input];
        if (widths[i] == 256 && embedded.Take(8).SequenceEqual(new byte[]{137,80,78,71,13,10,26,10})) File.WriteAllBytes(preview, embedded);
      }
      return widths;
    } finally { FreeLibrary(module); }
  }
  public static void Refresh(string executable) {
    var info = new ShellInfo();
    // Notify only this EXE and its folder; no Explorer restart or global cache deletion.
    if (SHGetFileInfo(executable, 0, ref info, (uint)Marshal.SizeOf(typeof(ShellInfo)), 0x4000) != IntPtr.Zero)
      SHUpdateImageW(executable, 0, 0, info.Index);
    SHChangeNotify(0x2000, 0x1005, executable, IntPtr.Zero); // UPDATEITEM, PATHW | FLUSH
    SHChangeNotify(0x1000, 0x1005, Path.GetDirectoryName(executable), IntPtr.Zero); // UPDATEDIR
  }
}
'@

$sizes = [BShotExeIcon]::Verify($exePath, $iconPath, (Join-Path $reportDirectory 'embedded-icon.png'))
[BShotExeIcon]::Refresh($exePath)
[ordered]@{
  executable = $exePath
  sourceIcon = $iconPath
  executableSha256 = (Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash.ToLowerInvariant()
  iconSha256 = (Get-FileHash -LiteralPath $iconPath -Algorithm SHA256).Hash.ToLowerInvariant()
  verifiedFrameSizes = $sizes
  shellNotified = $true
  checkedAt = [DateTime]::UtcNow.ToString('o')
} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $reportDirectory 'icon-check.json')
Write-Output "EXE icon verified ($($sizes -join ', ') px); Explorer notified."
