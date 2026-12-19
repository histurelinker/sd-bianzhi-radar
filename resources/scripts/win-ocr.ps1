param(
    [Parameter(Mandatory = $false)]
    [switch]$Probe,

    [Parameter(Mandatory = $false)]
    [string]$FilePath = "",

    [Parameter(Mandatory = $false)]
    [int]$MaxSliceHeight = 3200,

    [Parameter(Mandatory = $false)]
    [int]$OverlapPx = 90
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Emit-Json {
    param([hashtable]$Payload)
    $json = $Payload | ConvertTo-Json -Depth 6 -Compress
    [Console]::Out.WriteLine($json)
}

try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    Add-Type -AssemblyName System.Drawing

    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Storage.FileAccessMode, Windows.Foundation, ContentType = WindowsRuntime]

    $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and
        $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

    function Await-WinRT {
        param($WinRtTask, [Type]$ResultType)
        $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
        $netTask.Wait() | Out-Null
        return $netTask.Result
    }

    $maxDim = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    $langs = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })

    $engine = $null
    $usedLang = ""
    foreach ($candidate in @('zh-Hans-CN', 'zh-Hans', 'zh-CN', 'zh-Hant-HK', 'zh-Hant-TW')) {
        try {
            $langObj = [Windows.Globalization.Language]::new($candidate)
            $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
            if ($null -ne $eng) {
                $engine = $eng
                $usedLang = $candidate
                break
            }
        } catch {}
    }

    if ($null -eq $engine) {
        Emit-Json @{
            ok = $false
            available = $false
            reason = "no_chinese_ocr_pack"
            languages = $langs
            maxImageDimension = $maxDim
        }
        exit 0
    }

    function Run-OcrOnFile {
        param([string]$ImgPath)
        $sf = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImgPath)) ([Windows.Storage.StorageFile])
        $stream = Await-WinRT ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        try {
            $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $softBmp = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            try {
                $res = Await-WinRT ($engine.RecognizeAsync($softBmp)) ([Windows.Media.Ocr.OcrResult])
                $lines = New-Object System.Collections.Generic.List[string]
                foreach ($ln in $res.Lines) {
                    $t = ($ln.Text -replace '\s+', ' ').Trim()
                    if ($t.Length -gt 0) { $lines.Add($t) }
                }
                return $lines
            } finally {
                if ($null -ne $softBmp) { $softBmp.Dispose() }
            }
        } finally {
            if ($null -ne $stream) { $stream.Dispose() }
        }
    }

    if ($Probe) {
        # 用极小内存位图验证端到端识别管线可用（避免仅靠语言列表误报）
        $tmpProbe = Join-Path ([System.IO.Path]::GetTempPath()) ("qilu-ocr-probe-" + [Guid]::NewGuid().ToString("N") + ".png")
        try {
            $bmp = New-Object System.Drawing.Bitmap(220, 64)
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $g.Clear([System.Drawing.Color]::White)
                $font = New-Object System.Drawing.Font("Microsoft YaHei", 18)
                $brush = [System.Drawing.Brushes]::Black
                $g.DrawString("2026招聘", $font, $brush, 10, 14)
                $font.Dispose()
            } finally {
                $g.Dispose()
            }
            $bmp.Save($tmpProbe, [System.Drawing.Imaging.ImageFormat]::Png)
            $bmp.Dispose()
            $probeLines = Run-OcrOnFile -ImgPath $tmpProbe
            Emit-Json @{
                ok = $true
                available = $true
                language = $usedLang
                languages = $langs
                maxImageDimension = $maxDim
                sampleText = ($probeLines -join " ")
            }
        } finally {
            if (Test-Path -LiteralPath $tmpProbe) { Remove-Item -LiteralPath $tmpProbe -Force -ErrorAction SilentlyContinue }
        }
        exit 0
    }

    if (-not $FilePath -or -not (Test-Path -LiteralPath $FilePath)) {
        Emit-Json @{ ok = $false; reason = "file_not_found" }
        exit 0
    }

    $fi = Get-Item -LiteralPath $FilePath
    if ($fi.Length -gt 12582912) {
        Emit-Json @{ ok = $false; reason = "file_too_large" }
        exit 0
    }

    $absPath = $fi.FullName
    $img = [System.Drawing.Image]::FromFile($absPath)
    $width = $img.Width
    $height = $img.Height
    $maxPixels = 60000000
    if (($width * $height) -gt $maxPixels) {
        $img.Dispose()
        Emit-Json @{ ok = $false; reason = "image_pixels_exceed_limit"; width = $width; height = $height }
        exit 0
    }

    $effectiveSliceH = [Math]::Min($MaxSliceHeight, [Math]::Max(1000, $maxDim - 200))
    $allLines = New-Object System.Collections.Generic.List[string]
    $sliceCount = 0

    try {
        if ($width -le $maxDim -and $height -le $effectiveSliceH) {
            $img.Dispose()
            $img = $null
            $sliceCount = 1
            foreach ($ln in (Run-OcrOnFile -ImgPath $absPath)) {
                $allLines.Add($ln)
            }
        } else {
            # 超宽先等比缩放，超长图按重叠切片逐段识别并去重边界重复行
            $targetW = $width
            $scale = 1.0
            if ($width -gt $maxDim) {
                $scale = ($maxDim - 100) / [double]$width
                $targetW = [int][Math]::Floor($width * $scale)
            }
            $y = 0
            $maxSlices = 14
            while ($y -lt $height -and $sliceCount -lt $maxSlices) {
                $srcH = [Math]::Min([int][Math]::Floor($effectiveSliceH / $scale), $height - $y)
                if ($srcH -lt 24) { break }
                $dstH = [Math]::Max(24, [int][Math]::Floor($srcH * $scale))
                $sliceBmp = New-Object System.Drawing.Bitmap($targetW, $dstH)
                $g = [System.Drawing.Graphics]::FromImage($sliceBmp)
                try {
                    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                    $srcRect = New-Object System.Drawing.Rectangle(0, $y, $width, $srcH)
                    $dstRect = New-Object System.Drawing.Rectangle(0, 0, $targetW, $dstH)
                    $g.DrawImage($img, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
                } finally {
                    $g.Dispose()
                }
                $tmpSlice = Join-Path ([System.IO.Path]::GetTempPath()) ("qilu-ocr-slice-" + [Guid]::NewGuid().ToString("N") + ".png")
                try {
                    $sliceBmp.Save($tmpSlice, [System.Drawing.Imaging.ImageFormat]::Png)
                    $sliceBmp.Dispose()
                    $sliceLines = Run-OcrOnFile -ImgPath $tmpSlice
                    $sliceCount += 1
                    foreach ($ln in $sliceLines) {
                        # 边界去重：跳过与最近 4 行完全重复的重叠区域行
                        $dup = $false
                        $startIdx = [Math]::Max(0, $allLines.Count - 4)
                        for ($k = $startIdx; $k -lt $allLines.Count; $k++) {
                            if ($allLines[$k] -eq $ln) { $dup = $true; break }
                        }
                        if (-not $dup) {
                            $allLines.Add($ln)
                        }
                    }
                } finally {
                    if (Test-Path -LiteralPath $tmpSlice) { Remove-Item -LiteralPath $tmpSlice -Force -ErrorAction SilentlyContinue }
                }
                if (($y + $srcH) -ge $height) { break }
                $y = $y + $srcH - $OverlapPx
            }
        }
    } finally {
        if ($null -ne $img) { $img.Dispose() }
    }

    $joined = ($allLines -join "`n")
    if ($joined.Length -gt 60000) {
        $joined = $joined.Substring(0, 60000)
    }

    Emit-Json @{
        ok = $true
        language = $usedLang
        width = $width
        height = $height
        slices = $sliceCount
        lineCount = $allLines.Count
        text = $joined
    }
} catch {
    Emit-Json @{
        ok = $false
        reason = "exception"
        message = $_.Exception.Message
    }
}
