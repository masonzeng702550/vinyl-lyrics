# 黑膠歌詞 Windows 一鍵安裝
#
#   .\install.ps1            安裝黑膠歌詞畫面和 MV 小幫手
#   .\install.ps1 -NoMV      不裝 MV 小幫手
#
# 不用先下載整個專案，也可以在 PowerShell 直接執行：
#   iwr -useb https://raw.githubusercontent.com/masonzeng702550/vinyl-lyrics/main/install.ps1 | iex
#
# 需要：Spotify 桌面版（從官網下載，不能是 Microsoft Store 版）、Spicetify。
# 自動找 MV 另外需要 Python 3（https://www.python.org/downloads/）。
# 音效引擎（空間感、立體寬度）目前只支援 Mac；Windows 版會用 Spotify 內建等化器。
param(
    [switch]$NoMV,
    [switch]$NoApply,
    [string]$Repo = $(if ($env:VL_REPO) { $env:VL_REPO } else { "masonzeng702550/vinyl-lyrics" })
)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ProgressPreference = "SilentlyContinue"

function Step($t) { Write-Host ""; Write-Host $t -ForegroundColor White }
function Ok($t)   { Write-Host "  ✓ $t" -ForegroundColor Green }
function Warn($t) { Write-Host "  ! $t" -ForegroundColor Yellow }

$Data = Join-Path $env:LOCALAPPDATA "VinylLyrics"
$Here = if ($PSScriptRoot) { $PSScriptRoot } else { "" }

# 從專案資料夾拿檔案；用 iwr | iex 執行時沒有資料夾，改從 GitHub 下載
function Get-ProjectFile($rel, $dest) {
    $local = if ($Here) { Join-Path $Here $rel } else { "" }
    if ($local -and (Test-Path $local)) {
        Copy-Item $local $dest -Force
    } else {
        $url = "https://raw.githubusercontent.com/$Repo/main/$rel"
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dest
    }
}

# 主流程放在 & { } 裡：出錯時用 return 結束，用 iwr | iex 執行時才不會把 PowerShell 視窗關掉
& {
# ---------- Spicetify ----------
Step "1. 檢查 Spicetify"
$Spicetify = (Get-Command spicetify -ErrorAction SilentlyContinue).Source
if (-not $Spicetify) {
    $guess = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
    if (Test-Path $guess) { $Spicetify = $guess }
}
if (-not $Spicetify) {
    Write-Host "  找不到 Spicetify。請先在 PowerShell 安裝："
    Write-Host "    iwr -useb https://raw.githubusercontent.com/spicetify/cli/main/install.ps1 | iex"
    Write-Host "  裝好後重新打開 PowerShell，再執行一次這個安裝程式。"
    return
}
if (-not $NoApply) {
    $store = $null
    try { $store = Get-AppxPackage -Name "SpotifyAB.SpotifyMusic" -ErrorAction SilentlyContinue } catch { }
    if ($store) {
        Warn "偵測到 Microsoft Store 版的 Spotify，Spicetify 不支援。"
        Warn "請先移除它，改從 https://www.spotify.com/download/ 下載桌面版。"
        return
    }
    if (-not (Test-Path (Join-Path $env:APPDATA "Spotify\Spotify.exe"))) {
        Warn "找不到 Spotify 桌面版（%APPDATA%\Spotify），請先從 https://www.spotify.com/download/ 安裝。"
        return
    }
}
Ok "Spicetify：$Spicetify"

# ---------- 黑膠歌詞畫面 ----------
Step "2. 安裝黑膠歌詞畫面"
$ConfigDir = Split-Path -Parent ((& $Spicetify -c) | Select-Object -Last 1).Trim()
$ExtDir = Join-Path $ConfigDir "Extensions"
New-Item -ItemType Directory -Force -Path $ExtDir | Out-Null
Get-ProjectFile "extension/vinyl-lyrics.js" (Join-Path $ExtDir "vinyl-lyrics.js")
& $Spicetify config extensions vinyl-lyrics.js | Out-Null
Ok "已放到 $ExtDir"

# ---------- MV 小幫手 ----------
function Find-Pythonw {
    # 先試 py 啟動器，再試 python；Microsoft Store 的 python 捷徑只會開商店，要排除
    foreach ($spec in @("py -3", "python", "python3")) {
        $parts = $spec -split " "
        if (-not (Get-Command $parts[0] -ErrorAction SilentlyContinue)) { continue }
        try {
            $pyArgs = @($parts | Select-Object -Skip 1) + @("-c", "import sys; print(sys.executable)")
            $exe = (& $parts[0] @pyArgs 2>$null | Select-Object -Last 1)
            if ($LASTEXITCODE -eq 0 -and $exe -and (Test-Path $exe.Trim())) {
                $w = Join-Path (Split-Path -Parent $exe.Trim()) "pythonw.exe"
                if (Test-Path $w) { return $w }
            }
        } catch { }
    }
    return $null
}
function Stop-Helper {
    Get-CimInstance Win32_Process -Filter "Name = 'pythonw.exe' OR Name = 'python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*VinylLyrics*mv_helper.py*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if (-not $NoMV) {
    Step "3. 安裝 MV 小幫手（自動幫你找 YouTube MV）"
    $Pyw = Find-Pythonw
    if (-not $Pyw) {
        Warn "找不到 Python 3，略過 MV 小幫手。手動貼 MV 連結還是可以用。"
        Warn "想要自動找 MV：到 https://www.python.org/downloads/ 安裝 Python，再執行一次這個安裝程式。"
    } else {
        New-Item -ItemType Directory -Force -Path $Data | Out-Null
        Stop-Helper
        $Script = Join-Path $Data "mv_helper.py"
        Get-ProjectFile "mv-helper/mv_helper.py" $Script

        # 開機自動執行：在「啟動」資料夾放捷徑
        $Lnk = Join-Path ([Environment]::GetFolderPath("Startup")) "Vinyl Lyrics MV Helper.lnk"
        $sh = New-Object -ComObject WScript.Shell
        $s = $sh.CreateShortcut($Lnk)
        $s.TargetPath = $Pyw
        $s.Arguments = "-I `"$Script`""
        $s.WorkingDirectory = $Data
        $s.WindowStyle = 7
        $s.Description = "Vinyl Lyrics MV helper"
        $s.Save()

        Start-Process -FilePath $Pyw -ArgumentList @("-I", "`"$Script`"") -WorkingDirectory $Data -WindowStyle Hidden
        $up = $false
        for ($i = 0; $i -lt 10 -and -not $up; $i++) {
            Start-Sleep -Milliseconds 500
            try { $up = (Invoke-RestMethod -Uri "http://127.0.0.1:47823/health" -TimeoutSec 2).ok } catch { }
        }
        if ($up) { Ok "MV 小幫手已啟動，開機會自動執行" }
        else { Warn "MV 小幫手沒有回應，記錄檔：$Data\helper.log" }
    }
} else {
    Step "3. 略過 MV 小幫手"
}

Step "4. 音效引擎"
Ok "Windows 版會用 Spotify 內建等化器調低音、中音、高音（空間感和立體寬度目前只支援 Mac）"

# ---------- 套用 ----------
if (-not $NoApply) {
    Step "5. 套用到 Spotify"
    & $Spicetify apply
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  第一次使用或 Spotify 剛更新，改用 backup apply…"
        & $Spicetify backup apply
        if ($LASTEXITCODE -ne 0) { Warn "套用失敗，請把上面的訊息貼給作者"; return }
    }
}

Step "完成！"
Write-Host "  打開 Spotify，按播放列右下角的黑膠按鈕，或按 Ctrl+Alt+L。"
Write-Host "  移除：執行 uninstall.ps1"
}
