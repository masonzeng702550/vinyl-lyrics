# 黑膠歌詞 Windows 移除：停止 MV 小幫手、刪掉安裝的檔案、還原 Spotify
#
#   .\uninstall.ps1
#   或：iwr -useb https://raw.githubusercontent.com/masonzeng702550/vinyl-lyrics/main/uninstall.ps1 | iex
$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Get-CimInstance Win32_Process -Filter "Name = 'pythonw.exe' OR Name = 'python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*VinylLyrics*mv_helper.py*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1   # 等程式結束、放開記錄檔，資料夾才刪得掉
Remove-Item (Join-Path ([Environment]::GetFolderPath("Startup")) "Vinyl Lyrics MV Helper.lnk") -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $env:LOCALAPPDATA "VinylLyrics") -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "  ✓ 已停止並刪除 MV 小幫手"

$Spicetify = (Get-Command spicetify -ErrorAction SilentlyContinue).Source
if (-not $Spicetify) {
    $guess = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
    if (Test-Path $guess) { $Spicetify = $guess }
}
if ($Spicetify) {
    & $Spicetify config extensions vinyl-lyrics.js- | Out-Null
    $ConfigDir = Split-Path -Parent ((& $Spicetify -c) | Select-Object -Last 1).Trim()
    Remove-Item (Join-Path $ConfigDir "Extensions\vinyl-lyrics.js") -Force -ErrorAction SilentlyContinue
    & $Spicetify apply
    Write-Host "  ✓ 已從 Spotify 移除黑膠歌詞"
}
