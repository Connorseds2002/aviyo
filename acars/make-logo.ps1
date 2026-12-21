# Makes the app's logo files from the system's banner logo, web/assets/email-logo.png (the same one as the website's emails, 550x105, on white).
# Run it again only if the logo changes:  powershell -File acars/make-logo.ps1
#   logo-tail.png      the red tail on transparent, 256 px: top bar and window icon in ui.html (build.mjs inlines it)
#   logo-wordmark.png  the whole logo trimmed to its ink, on white: the welcome screen
#   icon.ico           the tail at 16/32/48/256 px: the .exe, the taskbar and the installer
# The pixel boxes below are for web/assets/email-logo.png; a different logo needs new ones (measure the red tail and the ink).
Add-Type -AssemblyName System.Drawing
$dir = $PSScriptRoot
$src = [System.Drawing.Bitmap]::FromFile("$dir\..\web\assets\email-logo.png")

$x0 = 10; $y0 = 11; $w = 104; $h = 79   # the tail (x 14-109, y 15-85 in the banner) plus a 4 px margin
$tail = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
for ($y = 0; $y -lt $h; $y++) { for ($x = 0; $x -lt $w; $x++) { $tail.SetPixel($x, $y, $src.GetPixel($x0 + $x, $y0 + $y)) } }
# Per row: between the leftmost and rightmost solid red is the tail (white kangaroo included), kept as it is.
# Outside it: transparent, except reddish edge pixels, which become logo red with alpha = how red they were.
$red = { param($c) $c.R -gt 150 -and $c.G -le 60 }
for ($y = 0; $y -lt $h; $y++) {
  $l = -1; $r = -1
  for ($x = 0; $x -lt $w; $x++) { if (& $red $tail.GetPixel($x, $y)) { if ($l -lt 0) { $l = $x }; $r = $x } }
  for ($x = 0; $x -lt $w; $x++) {
    if ($l -ge 0 -and $x -ge $l -and $x -le $r) { continue }
    $c = $tail.GetPixel($x, $y)
    $a = if ($l -ge 0 -and $c.R - $c.G -gt 60 -and [math]::Min([math]::Abs($x - $l), [math]::Abs($x - $r)) -le 2) { [int][math]::Round(255 * (255 - $c.G) / 232) } else { 0 }
    $tail.SetPixel($x, $y, [System.Drawing.Color]::FromArgb([math]::Max(0, [math]::Min(255, $a)), 193, 23, 23))
  }
}

function Square($img, $size) {   # the tail centred on a transparent square
  $out = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.SmoothingMode = 'HighQuality'; $g.PixelOffsetMode = 'HighQuality'
  $s = $size * 0.94 / [math]::Max($img.Width, $img.Height)
  $dw = $img.Width * $s; $dh = $img.Height * $s
  $g.DrawImage($img, [single](($size - $dw) / 2), [single](($size - $dh) / 2), [single]$dw, [single]$dh)
  $g.Dispose(); return $out
}
(Square $tail 256).Save("$dir\logo-tail.png", [System.Drawing.Imaging.ImageFormat]::Png)

# icon.ico holding PNG images (Windows Vista and later read them)
$pngs = foreach ($s in 16, 32, 48, 256) { $m = New-Object System.IO.MemoryStream; (Square $tail $s).Save($m, [System.Drawing.Imaging.ImageFormat]::Png); ,@($s, $m.ToArray()) }
$ico = New-Object System.IO.MemoryStream; $bw = New-Object System.IO.BinaryWriter $ico
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$pngs.Count)
$offset = 6 + 16 * $pngs.Count
foreach ($p in $pngs) { $s = $p[0]; $bytes = $p[1]
  $bw.Write([byte]($s % 256)); $bw.Write([byte]($s % 256)); $bw.Write([byte]0); $bw.Write([byte]0)   # 256 is written as 0
  $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$bytes.Length); $bw.Write([uint32]$offset); $offset += $bytes.Length }
foreach ($p in $pngs) { $bw.Write([byte[]]$p[1]) }
[System.IO.File]::WriteAllBytes("$dir\icon.ico", $ico.ToArray())

$src.Clone((New-Object System.Drawing.Rectangle 10, 11, 530, 79), [System.Drawing.Imaging.PixelFormat]::Format24bppRgb).Save("$dir\logo-wordmark.png", [System.Drawing.Imaging.ImageFormat]::Png)
$src.Dispose()
