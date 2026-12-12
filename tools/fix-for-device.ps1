<#
  fix-for-device.ps1 —— 把 B 站下来的音轨转成播放器/音箱认得的普通文件

  为什么需要它：
    B 站的音轨是 DASH 分片 MP4（头是 ftyp，跟着一串 moof，moov 里的时长是 0）。
    电脑播放器和小程序都吃得下，但很多音箱、车载、U 盘播放器只认「一整段、带索引」
    的普通 MP4 / 原生 FLAC，于是报「格式不支持」。B 站「Hi-Res 无损」还是把 FLAC
    封在 MP4 里，改名成 .flac 也不等于原生 FLAC。

  默认动作（不重编码，秒转）：
    AAC  → 标准 .m4a（-c:a copy，合并分片并补时长）
    FLAC → 原生 .flac（-c:a copy，真正 fLaC 开头）
    杜比 → 解码后存 .flac（E-AC-3 大多数设备解不了）
    加 -Mp3 统一转 320k MP3，兼容性最好；加 -Downsample 降到 44.1kHz/16bit。

  用法：
    powershell -ExecutionPolicy Bypass -File tools\fix-for-device.ps1 -Path "D:\下载\音频"
    或把文件夹拖到 tools\fix-for-device.bat 上。
#>
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$Path,
  [switch]$Mp3,
  [switch]$Downsample
)

$ErrorActionPreference = 'Continue'
$scriptDir = Split-Path -Parent $PSCommandPath
$repoRoot = Split-Path -Parent $scriptDir

function Find-Tool([string]$name) {
  $cands = New-Object System.Collections.ArrayList
  if ($name -eq 'ffmpeg' -and $env:FFMPEG) { [void]$cands.Add($env:FFMPEG) }
  if ($name -eq 'ffprobe' -and $env:FFPROBE) { [void]$cands.Add($env:FFPROBE) }
  [void]$cands.Add((Join-Path $repoRoot "tools\ffmpeg\$name.exe"))
  [void]$cands.Add((Join-Path $repoRoot "tools\ffmpeg\bin\$name.exe"))
  [void]$cands.Add((Join-Path $repoRoot "$name.exe"))
  $sibling = Join-Path (Split-Path -Parent $repoRoot) '_tools\ffmpeg'
  if (Test-Path $sibling) {
    Get-ChildItem -Path $sibling -Filter "$name.exe" -Recurse -ErrorAction SilentlyContinue |
      ForEach-Object { [void]$cands.Add($_.FullName) }
  }
  foreach ($c in $cands) { if ($c -and (Test-Path $c)) { return $c } }
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

$ffmpeg = Find-Tool 'ffmpeg'
$ffprobe = Find-Tool 'ffprobe'
if (-not $ffmpeg -or -not $ffprobe) {
  Write-Host '缺少 ffmpeg / ffprobe。' -ForegroundColor Red
  Write-Host '装一个再跑：winget install --id Gyan.FFmpeg -e'
  Write-Host '或者把 ffmpeg.exe、ffprobe.exe 放到 tools\ffmpeg\ 下。'
  exit 1
}

if (-not $Path -or $Path.Count -eq 0) { $Path = @((Get-Location).Path) }

$files = New-Object System.Collections.ArrayList
foreach ($p in $Path) {
  if (-not (Test-Path -LiteralPath $p)) { Write-Host "跳过（不存在）：$p" -ForegroundColor DarkYellow; continue }
  $item = Get-Item -LiteralPath $p
  if ($item.PSIsContainer) {
    Get-ChildItem -LiteralPath $item.FullName -File |
      Where-Object { $_.Extension -match '^\.(m4a|m4s|mp4|flac|aac|mp3|ogg|wav)$' } |
      ForEach-Object { [void]$files.Add($_) }
  } else {
    [void]$files.Add($item)
  }
}
if ($files.Count -eq 0) { Write-Host '没找到可处理的音频文件。'; exit 0 }

$total = $files.Count
$i = 0
$okCount = 0
$failCount = 0

foreach ($f in $files) {
  $i++
  $outDir = Join-Path $f.DirectoryName 'fixed'
  if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

  $json = & $ffprobe -v error -select_streams a:0 -print_format json `
    -show_entries 'stream=codec_name,sample_rate,channels,bits_per_raw_sample:format=duration' `
    -i $f.FullName 2>$null
  $probeCode = $LASTEXITCODE
  $info = $null
  if ($probeCode -eq 0 -and $json) {
    try { $info = ($json -join "`n") | ConvertFrom-Json } catch { $info = $null }
  }
  $st = if ($info) { @($info.streams)[0] } else { $null }
  if (-not $st) { Write-Host "[$i/$total] 跳过（读不出音轨）：$($f.Name)" -ForegroundColor DarkYellow; continue }

  $codec = [string]$st.codec_name
  $rate = if ($st.sample_rate) { [int]$st.sample_rate } else { 0 }
  $base = [System.IO.Path]::GetFileNameWithoutExtension($f.Name)

  $outName = $null
  $codecArgs = @()
  $note = ''

  if ($Mp3) {
    $outName = "$base.mp3"
    $codecArgs = @('-c:a', 'libmp3lame', '-b:a', '320k')
    $note = '统一转 MP3 320k'
  } elseif ($codec -eq 'flac') {
    $outName = "$base.flac"
    $codecArgs = @('-c:a', 'copy')
    $note = '原生 FLAC（不重编码）'
  } elseif ($codec -eq 'aac') {
    $outName = "$base.m4a"
    $codecArgs = @('-c:a', 'copy', '-movflags', '+faststart')
    $note = '标准 M4A（不重编码）'
  } elseif ($codec -in @('eac3', 'ac3', 'opus', 'vorbis', 'mp3')) {
    $outName = "$base.flac"
    $codecArgs = @('-c:a', 'flac')
    $note = "$codec 转 FLAC（需解码，体积会变大）"
  } else {
    $outName = "$base.m4a"
    $codecArgs = @('-c:a', 'aac', '-b:a', '256k')
    $note = "$codec 转 AAC"
  }

  if ($Downsample) {
    if ($outName -match '\.mp3$') { $codecArgs = @('-c:a', 'libmp3lame', '-b:a', '320k') }
    elseif ($outName -match '\.flac$') { $codecArgs = @('-c:a', 'flac', '-sample_fmt', 's16') }
    else { $codecArgs = @('-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart') }
    $codecArgs += @('-ar', '44100', '-ac', '2')
    $note += '，重采样 44.1kHz/立体声'
  }

  $outFile = Join-Path $outDir $outName
  if (Test-Path -LiteralPath $outFile) {
    $outFile = Join-Path $outDir ("$base-2" + [System.IO.Path]::GetExtension($outName))
  }

  $ffArgs = @('-hide_banner', '-v', 'error', '-nostdin', '-y', '-i', $f.FullName, '-vn') + $codecArgs + @($outFile)

  Write-Host ("[{0}/{1}] {2}" -f $i, $total, $f.Name) -NoNewline
  & $ffmpeg @ffArgs 2>$null
  $code = $LASTEXITCODE
  if ($code -eq 0 -and (Test-Path -LiteralPath $outFile)) {
    $size = [math]::Round((Get-Item -LiteralPath $outFile).Length / 1MB, 2)
    $sr = if ($rate -gt 0) { " · $([math]::Round($rate / 1000, 1))kHz" } else { '' }
    Write-Host ("  →  {0}  {1} MB  ({2}{3})" -f (Split-Path -Leaf $outFile), $size, $note, $sr) -ForegroundColor Green
    $okCount++
  } else {
    Write-Host "  ×  转换失败（退出码 $code）" -ForegroundColor Red
    $failCount++
  }
}

Write-Host ''
Write-Host "完成：成功 $okCount 个，失败 $failCount 个，结果在各文件夹的 fixed\ 下。"
if ($failCount -gt 0) { exit 1 }
