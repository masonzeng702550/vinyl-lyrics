#!/bin/bash
# 編譯黑膠音效引擎（VinylSound.app）。只需要 Xcode Command Line Tools（xcode-select --install）。
# 一般使用者不用跑這個：install.sh 會直接下載 GitHub Releases 上編好的版本。
#
# 用法：./build.sh [輸出資料夾]              只編這台電腦的架構，預設輸出到 ./build
#       ./build.sh --universal [輸出資料夾]  同時編 Apple 晶片和 Intel（發布用）
set -euo pipefail
cd "$(dirname "$0")"
ARCHS="$(uname -m)"
if [[ "${1:-}" == "--universal" ]]; then ARCHS="arm64 x86_64"; shift; fi
OUT="${1:-$(pwd)/build}"
APP="$OUT/VinylSound.app"
SDK="$(xcrun --sdk macosx --show-sdk-path)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
for A in $ARCHS; do
    echo "› 編譯音效引擎（${A}）"
    xcrun --sdk macosx swiftc -O -D PROCESS_TAP \
        -target "$A-apple-macos14.2" -sdk "$SDK" \
        -module-cache-path "$TMP/mc-$A" \
        -o "$TMP/VinylSound-$A" Sources/*.swift
done
lipo -create "$TMP"/VinylSound-* -output "$APP/Contents/MacOS/VinylSound"
cp Packaging/Info.plist "$APP/Contents/Info.plist"
# 必須簽章（即使是 ad-hoc），macOS 才會把真正的系統聲音交給 process tap
codesign --force --sign - --entitlements Packaging/VinylSound.entitlements "$APP" 2>&1 | { grep -v "replacing existing signature" || true; }
echo "✓ ${APP}（$(lipo -archs "$APP/Contents/MacOS/VinylSound")）"
