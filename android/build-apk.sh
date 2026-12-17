#!/usr/bin/env bash
# Package the static boardtutor build as a debug-signed APK (manual
# aapt2/javac/d8 pipeline, no Gradle). The WebView shell serves the static
# assets under https://appassets.androidplatform.net/ via
# shouldInterceptRequest; loading them from file:///android_asset/ breaks
# ES module scripts and crossorigin CSS (CORS, "null" origin) and the app
# opens on a black screen.
#
# Usage:
#   STATIC_DIR=<static build output dir> ./build-apk.sh [versionName] [versionCode]
# Env:
#   BOARDAPK_HOME  dir holding jdk-*/ , android-sdk/ and build/debug.keystore
#                  (default ~/workspace/boardapk)
#   OUT_APK        output path (default ~/workspace/your_files/boardtutor.apk)
set -euo pipefail

VERSION_NAME="${1:-1.2}"
VERSION_CODE="${2:-3}"
HERE="$(cd "$(dirname "$0")" && pwd)"
BOARDAPK_HOME="${BOARDAPK_HOME:-$HOME/workspace/boardapk}"
OUT_APK="${OUT_APK:-$HOME/workspace/your_files/boardtutor.apk}"
STATIC_DIR="${STATIC_DIR:?set STATIC_DIR to the static build output directory}"

JAVA_HOME="$(ls -d "$BOARDAPK_HOME"/jdk-*/ | head -1)"
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"
BT="$BOARDAPK_HOME/android-sdk/build-tools/34.0.0"
ANDROID_JAR="$BOARDAPK_HOME/android-sdk/platforms/android-34/android.jar"
KEYSTORE="$BOARDAPK_HOME/build/debug.keystore"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/assets" "$WORK/classes" "$WORK/dex"
cp -r "$STATIC_DIR"/. "$WORK/assets/"
# PWA-only files that must not ship inside the APK.
rm -f "$WORK/assets/CNAME" "$WORK/assets/.nojekyll"

"$BT/aapt2" compile --dir "$HERE/app/res" -o "$WORK/res.zip"
"$BT/aapt2" link -o "$WORK/unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$HERE/app/AndroidManifest.xml" \
  -A "$WORK/assets" \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
  --min-sdk-version 24 --target-sdk-version 34 \
  "$WORK/res.zip"

"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 17 -target 17 -cp "$ANDROID_JAR" -d "$WORK/classes" \
  "$HERE/app/src/club/slpd/boardtutor/MainActivity.java"
"$BT/d8" --lib "$ANDROID_JAR" --min-api 24 --output "$WORK/dex" \
  $(find "$WORK/classes" -name '*.class')
(cd "$WORK/dex" && zip -q "$WORK/unsigned.apk" classes.dex)

"$BT/zipalign" -f 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:android \
  --ks-key-alias androiddebugkey --key-pass pass:android \
  --out "$OUT_APK" "$WORK/aligned.apk"
"$BT/apksigner" verify "$OUT_APK"
"$BT/aapt" dump badging "$OUT_APK" | head -3
ls -lh "$OUT_APK"
