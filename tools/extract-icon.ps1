param([string]$Path,[string]$Out,[int]$Size=256)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$cs = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class JIc {
  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; public SIZE(int c,int y){cx=c;cy=y;} }
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItemImageFactory { void GetImage(SIZE size, int flags, out IntPtr phbm); }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)]
  private static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory factory);
  [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr h);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hdc);
  [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
  [DllImport("gdi32.dll")] private static extern int GetDIBits(IntPtr hdc, IntPtr hbm, uint start, uint lines, IntPtr bits, ref BITMAPINFO bmi, uint usage);
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr h, IntPtr hdc);

  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public uint biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount; public uint biCompression; public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter; public uint biClrUsed; public uint biClrImportant; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO { public BITMAPINFOHEADER h; public uint c1, c2, c3; }

  public static bool Save(string path, string outFile, int size) {
    IShellItemImageFactory f;
    var iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
    SHCreateItemFromParsingName(path, IntPtr.Zero, iid, out f);
    IntPtr hbm;
    f.GetImage(new SIZE(size,size), 0x4, out hbm);

    var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
    var bd = bmp.LockBits(new Rectangle(0,0,size,size), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
    var bi = new BITMAPINFO();
    bi.h.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
    bi.h.biWidth = size; bi.h.biHeight = -size; bi.h.biPlanes = 1; bi.h.biBitCount = 32; bi.h.biCompression = 0;
    IntPtr hdc = GetDC(IntPtr.Zero);
    GetDIBits(hdc, hbm, 0, (uint)size, bd.Scan0, ref bi, 0);
    ReleaseDC(IntPtr.Zero, hdc);
    bmp.UnlockBits(bd);
    // premultiplied -> straight alpha
    for (int y = 0; y < size; y++) {
      IntPtr row = (IntPtr)((long)bd.Scan0 + y * bd.Stride);
      for (int x = 0; x < size; x++) {
        int o = x * 4;
        int b = Marshal.ReadByte(row, o), g = Marshal.ReadByte(row, o+1), r = Marshal.ReadByte(row, o+2), a = Marshal.ReadByte(row, o+3);
        if (a > 0 && a < 255) { r = Math.Min(255, r*255/a); g = Math.Min(255, g*255/a); b = Math.Min(255, b*255/a); }
        else if (a == 0) { r = g = b = 0; }
        Marshal.WriteByte(row, o, (byte)b); Marshal.WriteByte(row, o+1, (byte)g); Marshal.WriteByte(row, o+2, (byte)r);
      }
    }
    bmp.Save(outFile, ImageFormat.Png);
    bmp.Dispose();
    DeleteObject(hbm);
    return true;
  }
}
'@
Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing
[JIc]::Save($Path,$Out,$Size) | Out-Null
$img=[System.Drawing.Bitmap]::FromFile($Out)
$c=$img.GetPixel(1,1)
"  ok {0} {1}x{2} corner-alpha={3} {4} B" -f (Split-Path $Out -Leaf),$img.Width,$img.Height,$c.A,(Get-Item $Out).Length
$img.Dispose()
