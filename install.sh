#!/bin/bash
# 黑膠歌詞 一鍵安裝
#
# 一行安裝（不用先下載專案）：
#   curl -fsSL https://raw.githubusercontent.com/masonzeng702550/vinyl-lyrics/main/install.sh | bash
#
#   ./install.sh              安裝全部（黑膠歌詞畫面、MV 小幫手、音效引擎）
#   ./install.sh --no-sound   不裝音效引擎
#   ./install.sh --no-mv      不裝 MV 小幫手
#   ./install.sh --build      音效引擎改成在本機編譯（需要 Xcode Command Line Tools）
#
# 需要：macOS、已安裝 Spotify 和 Spicetify。音效引擎另外需要 macOS 14.2 以上，
# 預設會從 GitHub Releases 下載編好的版本，不用另外裝開發工具。
set -euo pipefail
REPO="${VL_REPO:-masonzeng702550/vinyl-lyrics}"

# 用 curl ... | bash 執行時旁邊沒有專案檔案：先下載整個專案到暫存資料夾，再從那裡執行
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
if [[ ! -f "$HERE/extension/vinyl-lyrics.js" ]]; then
    [[ -z "${VL_BOOTSTRAPPED:-}" ]] || { echo "下載的專案不完整"; exit 1; }
    SRC="$(mktemp -d)"
    echo "› 下載黑膠歌詞…"
    curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" | tar -xz -C "$SRC" --strip-components 1 ||
        { echo "下載失敗，請檢查網路後再試一次"; exit 1; }
    VL_BOOTSTRAPPED=1 exec bash "$SRC/install.sh" "$@"
fi
cd "$HERE"
ROOT="$(pwd)"

WANT_SOUND=1
WANT_MV=1
FORCE_BUILD=0
for a in "$@"; do
    case "$a" in
        --no-sound) WANT_SOUND=0 ;;
        --no-mv) WANT_MV=0 ;;
        --build) FORCE_BUILD=1 ;;
        -h|--help) sed -n 2,15p "$0"; exit 0 ;;
        *) echo "不認得的參數：$a"; exit 1 ;;
    esac
done

DATA="$HOME/Library/Application Support/VinylLyrics"
AGENTS="$HOME/Library/LaunchAgents"
UID_NUM="$(id -u)"
ok()   { printf "  \033[32m✓\033[0m %s\n" "$1"; }
warn() { printf "  \033[33m!\033[0m %s\n" "$1"; }
step() { printf "\n\033[1m%s\033[0m\n" "$1"; }

[[ "$(uname)" == "Darwin" ]] || { echo "只支援 macOS"; exit 1; }

# ---------- Spicetify ----------
step "1. 檢查 Spicetify"
SPICETIFY="$(command -v spicetify || true)"
[[ -z "$SPICETIFY" && -x "$HOME/.spicetify/spicetify" ]] && SPICETIFY="$HOME/.spicetify/spicetify"
if [[ -z "$SPICETIFY" ]]; then
    echo "  找不到 Spicetify。請先安裝："
    echo "    curl -fsSL https://raw.githubusercontent.com/spicetify/cli/main/install.sh | sh"
    echo "  裝好後再執行一次 ./install.sh"
    exit 1
fi
[[ -d /Applications/Spotify.app ]] || { echo "  找不到 /Applications/Spotify.app，請先安裝 Spotify 桌面版"; exit 1; }
ok "Spicetify：$SPICETIFY"

# ---------- 黑膠歌詞畫面 ----------
step "2. 安裝黑膠歌詞畫面"
CONFIG_DIR="$(dirname "$("$SPICETIFY" -c)")"
mkdir -p "$CONFIG_DIR/Extensions"
cp "$ROOT/extension/vinyl-lyrics.js" "$CONFIG_DIR/Extensions/vinyl-lyrics.js"
"$SPICETIFY" config extensions vinyl-lyrics.js >/dev/null
ok "已放到 $CONFIG_DIR/Extensions"

mkdir -p "$DATA" "$AGENTS"

load_agent() {   # $1 = label, $2 = plist path
    launchctl bootout "gui/$UID_NUM/$1" 2>/dev/null || true
    # bootout 是非同步的，等舊的完全停掉再啟動
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        launchctl print "gui/$UID_NUM/$1" >/dev/null 2>&1 || break
        sleep 0.5
    done
    for try in 1 2 3; do
        launchctl bootstrap "gui/$UID_NUM" "$2" 2>/dev/null && return 0
        sleep 1
    done
    launchctl bootstrap "gui/$UID_NUM" "$2"
}

# ---------- MV 小幫手 ----------
if [[ $WANT_MV == 1 ]]; then
    step "3. 安裝 MV 小幫手（自動幫你找 YouTube MV）"
    cp "$ROOT/mv-helper/mv_helper.py" "$DATA/mv_helper.py"
    PL="$AGENTS/com.vinyllyrics.mvhelper.plist"
    cat > "$PL" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.vinyllyrics.mvhelper</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/python3</string><string>-I</string><string>$DATA/mv_helper.py</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$DATA/helper.log</string>
  <key>StandardErrorPath</key><string>$DATA/helper.log</string>
</dict>
</plist>
EOF
    load_agent com.vinyllyrics.mvhelper "$PL"
    ok "MV 小幫手已啟動，開機會自動執行"
else
    step "3. 略過 MV 小幫手"
fi

# ---------- 音效引擎 ----------
# 先下載 GitHub Releases 上編好的通用版（Apple 晶片＋Intel）；失敗才改在本機編譯。
# 用 curl 下載的檔案不會被 macOS 加上「隔離」標記，所以 ad-hoc 簽章的程式也能直接執行。
download_engine() {
    local url="${VL_ENGINE_URL:-https://github.com/$REPO/releases/latest/download/VinylSound.zip}"
    local tmp; tmp="$(mktemp -d)"
    echo "  › 下載編好的音效引擎…"
    if ! curl -fsL --retry 2 -o "$tmp/VinylSound.zip" "$url" ||
       ! curl -fsL --retry 2 -o "$tmp/sha256" "$url.sha256"; then
        warn "下載失敗（可能還沒有發布版本，或網路不通）"; rm -rf "$tmp"; return 1
    fi
    if [[ "$(shasum -a 256 "$tmp/VinylSound.zip" | awk '{print $1}')" != "$(tr -d '[:space:]' < "$tmp/sha256")" ]]; then
        warn "下載的檔案檢查碼不符，不使用"; rm -rf "$tmp"; return 1
    fi
    ditto -x -k "$tmp/VinylSound.zip" "$tmp/x"
    local app="$tmp/x/VinylSound.app"
    if ! codesign --verify --strict "$app" 2>/dev/null ||
       ! codesign -d --entitlements - "$app" 2>/dev/null | grep -q "device.audio-input" ||
       ! lipo -archs "$app/Contents/MacOS/VinylSound" 2>/dev/null | grep -qw "$(uname -m)"; then
        warn "下載的檔案不完整或不支援這台電腦，不使用"; rm -rf "$tmp"; return 1
    fi
    xattr -dr com.apple.quarantine "$app" 2>/dev/null || true
    rm -rf "$DATA/VinylSound.app"
    mv "$app" "$DATA/VinylSound.app"
    rm -rf "$tmp"
    ok "已下載（$(lipo -archs "$DATA/VinylSound.app/Contents/MacOS/VinylSound")）"
}
build_engine() {
    if ! xcrun --find swiftc >/dev/null 2>&1; then
        warn "沒有 Xcode Command Line Tools，沒辦法在本機編譯（xcode-select --install 可安裝）"
        return 1
    fi
    [[ -x "$ROOT/sound-engine/build.sh" ]] || { warn "找不到 sound-engine/build.sh"; return 1; }
    "$ROOT/sound-engine/build.sh" "$DATA" | sed 's/^/  /'
}
get_engine() {
    launchctl bootout "gui/$UID_NUM/com.vinyllyrics.sound" 2>/dev/null || true
    if [[ $FORCE_BUILD == 1 ]]; then build_engine; return; fi
    download_engine && return 0
    echo "  › 改在本機編譯…"
    build_engine
}

if [[ $WANT_SOUND == 1 ]]; then
    step "4. 安裝音效引擎（低音、空間感、立體寬度）"
    OS_VER="$(sw_vers -productVersion)"
    if [[ "$(printf '%s\n14.2\n' "$OS_VER" | sort -V | head -1)" != "14.2" ]]; then
        warn "macOS $OS_VER 太舊（需要 14.2 以上），略過音效引擎；面板會只用 Spotify 等化器。"
    elif ! get_engine; then
        warn "音效引擎沒裝成，面板會只用 Spotify 等化器。"
    else
        PL="$AGENTS/com.vinyllyrics.sound.plist"
        cat > "$PL" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.vinyllyrics.sound</string>
  <key>ProgramArguments</key>
  <array><string>$DATA/VinylSound.app/Contents/MacOS/VinylSound</string></array>
  <key>AssociatedBundleIdentifiers</key><string>com.vinyllyrics.sound</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$DATA/sound.log</string>
  <key>StandardErrorPath</key><string>$DATA/sound.log</string>
</dict>
</plist>
EOF
        load_agent com.vinyllyrics.sound "$PL"
        ok "音效引擎已啟動，開機會自動執行"
        echo "  第一次在面板開啟音效時，macOS 會詢問是否允許「錄製系統音訊」，請按允許。"
    fi
else
    step "4. 略過音效引擎"
fi

# ---------- 套用 ----------
step "5. 套用到 Spotify"
set +e
OUT="$("$SPICETIFY" apply 2>&1)"; RC=$?
echo "$OUT" | sed 's/^/  /'
if [[ $RC -ne 0 ]] && echo "$OUT" | grep -qi "Cannot write\|operation not permitted"; then
    echo
    echo "  ✗ 終端機沒有權限修改 Spotify。"
    echo "    到「系統設定 › 隱私權與安全性 › App 管理」允許你的終端機 App，"
    echo "    重新打開終端機後再執行一次 ./install.sh"
    exit 1
elif [[ $RC -ne 0 ]] || echo "$OUT" | grep -qi "backup"; then
    echo "  第一次使用或 Spotify 剛更新，改用 backup apply…"
    "$SPICETIFY" backup apply || exit 1
fi
set -e

step "完成！"
echo "  打開 Spotify，按播放列右下角的黑膠按鈕，或按 ⌥⌘L。"
echo "  移除：./uninstall.sh"
