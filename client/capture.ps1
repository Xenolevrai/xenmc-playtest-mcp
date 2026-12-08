# Capture de la fenetre d'un processus (PrintWindow + PW_RENDERFULLCONTENT : marche pour une fenetre OpenGL
# meme recouverte), recadree sur une zone (fractions x y l h), reduite a MaxWidth et enregistree en PNG.
# Usage : capture.ps1 <pid> <sortie.png> <x> <y> <l> <h> [MaxWidth]
# (fichier en ASCII : PowerShell 5.1 lit un .ps1 sans BOM en ANSI)
param([int]$ProcId, [string]$Out, [double]$ZX = 0, [double]$ZY = 0, [double]$ZW = 1, [double]$ZH = 1, [int]$MaxWidth = 854)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Win {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[Win]::SetProcessDPIAware() | Out-Null
$hwnd = (Get-Process -Id $ProcId).MainWindowHandle
if ($hwnd -eq [IntPtr]::Zero) { throw "client window not found (still loading?)" }
$r = New-Object Win+RECT
[Win]::GetClientRect($hwnd, [ref]$r) | Out-Null
$bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[Win]::PrintWindow($hwnd, $hdc, 3) | Out-Null   # 1 = client area, 2 = PW_RENDERFULLCONTENT
$g.ReleaseHdc($hdc); $g.Dispose()
$rect = New-Object System.Drawing.Rectangle ([int]($ZX * $bmp.Width)), ([int]($ZY * $bmp.Height)), ([int]($ZW * $bmp.Width)), ([int]($ZH * $bmp.Height))
$crop = $bmp.Clone($rect, $bmp.PixelFormat)
$scale = [Math]::Min(1.0, $MaxWidth / $crop.Width)
$final = New-Object System.Drawing.Bitmap ([int]($crop.Width * $scale)), ([int]($crop.Height * $scale))
$g2 = [System.Drawing.Graphics]::FromImage($final)
$g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
$g2.DrawImage($crop, 0, 0, $final.Width, $final.Height); $g2.Dispose()
$final.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$final.Dispose(); $crop.Dispose(); $bmp.Dispose()
