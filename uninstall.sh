#!/bin/bash
# 黑膠歌詞 移除：停止背景程式、刪除安裝的檔案、把 Spotify 還原成沒有這個擴充。
set -uo pipefail
UID_NUM="$(id -u)"
DATA="$HOME/Library/Application Support/VinylLyrics"
AGENTS="$HOME/Library/LaunchAgents"

for label in com.vinyllyrics.sound com.vinyllyrics.mvhelper; do
    launchctl bootout "gui/$UID_NUM/$label" 2>/dev/null && echo "✓ 已停止 $label"
    rm -f "$AGENTS/$label.plist"
done
# 音效引擎結束時會自己把聲音還原

rm -rf "$DATA"
echo "✓ 已刪除 $DATA"

SPICETIFY="$(command -v spicetify || true)"
[[ -z "$SPICETIFY" && -x "$HOME/.spicetify/spicetify" ]] && SPICETIFY="$HOME/.spicetify/spicetify"
if [[ -n "$SPICETIFY" ]]; then
    CONFIG_DIR="$(dirname "$("$SPICETIFY" -c)")"
    "$SPICETIFY" config extensions vinyl-lyrics.js- >/dev/null 2>&1
    rm -f "$CONFIG_DIR/Extensions/vinyl-lyrics.js"
    "$SPICETIFY" apply && echo "✓ Spotify 已移除黑膠歌詞"
fi
echo "完成。"
