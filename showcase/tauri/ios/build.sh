#!/bin/bash
# Jarvis for iOS (needs a Mac with Xcode, xcodegen, cocoapods and the Rust iOS targets; see AGENTS.md).
#   ./build.sh web    only the page, into dist/
#   ./build.sh init   the page, then the Xcode project (src-tauri/gen/apple), once per clone
#   ./build.sh dev    the page, then run on a simulator or a plugged-in iPhone (pass its name to pick one)
#   ./build.sh        the page, then a release build (.ipa); signing needs APPLE_DEVELOPMENT_TEAM
set -euo pipefail
cd "$(dirname "$0")"
WEB=../../ios
ES="${ESBUILD:-../sidecar/node_modules/.bin/esbuild}"
[ -x "$ES" ] || { echo "esbuild not found: run 'npm ci' in showcase/tauri/sidecar, or set ESBUILD" >&2; exit 1; }

# The page: its HTML and CSS as they are, Jarvis's two faces, and one script (the CSP allows no inline code).
rm -rf dist && mkdir -p dist/fonts
cp "$WEB/index.html" "$WEB/ios.css" dist/
# Jarvis on the call screen: the desktop's own drawing code, as it is.
mkdir -p dist/jarvis && cp ../../jarvis/core.js ../../jarvis/jarvis.js ../../jarvis/10-dither.js dist/jarvis/
cp ../../onboarding/fonts/doto.woff2 ../../onboarding/fonts/martian-mono.woff2 dist/fonts/
"$ES" "$WEB/app.mjs" --bundle --platform=browser --format=iife --target=safari15 --minify --external:ws --outfile=dist/app.js --log-level=warning

MODE="${1:-build}"
[ "$MODE" = web ] && exit 0
cd src-tauri
[ -d gen/apple ] || cargo tauri ios init
case "$MODE" in
  init) ;;
  dev) shift; cargo tauri ios dev "$@" ;;
  build) cargo tauri ios build ;;
  *) echo "unknown mode: $MODE (web, init, dev or nothing)" >&2; exit 1 ;;
esac
