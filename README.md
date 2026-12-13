# 黑膠歌詞 Vinyl Lyrics

Spotify 桌面版的全螢幕歌詞畫面：左邊是旋轉的黑膠唱片（中間是專輯封面，暫停時唱針會抬起），右邊是同步歌詞，背景可以播放這首歌的 MV。

## 功能

- **黑膠＋同步歌詞**：簡體歌詞會自動轉成繁體。
- **MV 背景**：自動到 YouTube 找官方 MV，加上毛玻璃效果。快轉時會跟著跳，可以微調時間，也會隱藏 YouTube 的字幕、標題和 logo。
- **配色**：依專輯封面自動配色，或手動選，可以只套用到某位歌手。
- **小功能**：迷你播放控制、黑膠下方的播放條、標題太長時改成跑馬燈、背景暗度（MV 太亮時會自動加深）。
- **音效**：一個開關、11 種效果，可以調低音、中音、高音、空間感和立體寬度。
  - 有裝音效引擎時：低音、空間感、寬度在系統層處理，效果比較紮實。
  - 沒裝時：只用 Spotify 內建等化器（沒有空間感和寬度）。

## 支援的系統

| 功能 | macOS | Windows |
|---|---|---|
| 黑膠、同步歌詞、配色、迷你控制、置中 | 支援 | 支援 |
| MV 背景（手動貼連結） | 支援 | 支援 |
| 自動找 MV | 支援 | 支援（需要 Python 3） |
| 音效：低音、中音、高音（Spotify 等化器） | 支援 | 支援 |
| 音效：空間感、立體寬度、更紮實的低音（音效引擎） | 支援（macOS 14.2 以上） | 不支援 |
| 快捷鍵 | ⌥⌘L | Ctrl+Alt+L |

## 安裝（macOS）

需要：[Spotify 桌面版](https://www.spotify.com/download/)、[Spicetify](https://spicetify.app)。

打開「終端機」，貼上：

```bash
curl -fsSL https://raw.githubusercontent.com/masonzeng702550/vinyl-lyrics/main/install.sh | bash
```

或下載整個專案後執行：

```bash
git clone https://github.com/masonzeng702550/vinyl-lyrics.git
cd vinyl-lyrics
./install.sh
```

裝好後，按 Spotify 播放列右下角的黑膠按鈕，或按 ⌥⌘L。

可以只裝一部分（用一行安裝時，把最後的 `bash` 換成 `bash -s -- --no-sound`）：

```bash
./install.sh --no-sound   # 不裝音效引擎
./install.sh --no-mv      # 不裝 MV 小幫手
./install.sh --build      # 音效引擎在本機編譯，不下載
```

### 第一次可能遇到的問題

- **「Cannot write to Spotify's application files」**：到「系統設定 › 隱私權與安全性 › App 管理」允許你的終端機 App，重開終端機後再執行一次安裝指令。
- **音效引擎**：需要 macOS 14.2 以上。安裝程式會從 GitHub Releases 下載編好的版本（Apple 晶片和 Intel 都能用），會先核對檢查碼才使用，不用另外裝開發工具。下載失敗時，如果電腦有 Xcode Command Line Tools，會改成在本機編譯。想自己編譯可以用 `./install.sh --build`。
- **第一次開啟音效**：macOS 會詢問是否允許「錄製系統音訊」，請按允許。音效引擎更新後可能會再問一次。
- **Spotify 更新後畫面不見**：再執行一次安裝指令，或只跑 `spicetify backup apply`。

## 安裝（Windows）

需要：[Spotify 桌面版](https://www.spotify.com/download/)（**不能**是 Microsoft Store 版）、[Spicetify](https://spicetify.app)。想自動找 MV 的話，另外安裝 [Python 3](https://www.python.org/downloads/)。

打開 PowerShell，貼上：

```powershell
iwr -useb https://raw.githubusercontent.com/masonzeng702550/vinyl-lyrics/main/install.ps1 | iex
```

或下載整個專案後，在資料夾裡執行 `.\install.ps1`（加 `-NoMV` 不裝 MV 小幫手）。如果出現「無法載入，因為這個系統上已停用指令碼執行」，先執行 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。

裝好後，按 Spotify 播放列右下角的黑膠按鈕，或按 Ctrl+Alt+L。

## 移除

macOS：

```bash
curl -fsSL https://raw.githubusercontent.com/masonzeng702550/vinyl-lyrics/main/uninstall.sh | bash
```

Windows（PowerShell）：

```powershell
iwr -useb https://raw.githubusercontent.com/masonzeng702550/vinyl-lyrics/main/uninstall.ps1 | iex
```

背景程式會停止，安裝的檔案會刪除，Spotify 會還原。

## 組成

| 部分 | 內容 | 安裝位置 |
|---|---|---|
| `extension/vinyl-lyrics.js` | 黑膠歌詞畫面（Spicetify 擴充） | `~/.config/spicetify/Extensions/` |
| `mv-helper/mv_helper.py` | MV 小幫手：用你的網路搜尋 YouTube，挑出官方 MV | Mac：`~/Library/Application Support/VinylLyrics/`；Windows：`%LOCALAPPDATA%\VinylLyrics\`。開機自動執行 |
| `sound-engine/` | 音效引擎（Swift，只有 Mac）：處理系統聲音的低音、空間感、立體寬度、限幅器 | Mac 同上，`VinylSound.app`，開機自動執行 |

背景程式都只在本機 `127.0.0.1` 執行（MV 小幫手 47823、音效引擎 47824），而且只接受 Spotify 的要求。

## 隱私與注意事項

- MV 小幫手會把**歌名和歌手名**送到 YouTube 搜尋，結果快取在本機。
- 音效引擎開啟時會處理**整台電腦的聲音**，只在本機處理，不會錄下或傳出去。關掉音效或移除後，聲音立刻恢復正常。
- 修改 Spotify 用戶端（Spicetify）不符合 Spotify 的服務條款，MV 小幫手讀取 YouTube 搜尋頁也不是 YouTube 正式開放的方式。請自行評估後使用。

## 發布新版音效引擎（維護者）

推上 `v` 開頭的 tag，GitHub Actions 就會編譯通用版並放到 Releases：

```bash
git tag v1.0.0
git push origin v1.0.0
```
