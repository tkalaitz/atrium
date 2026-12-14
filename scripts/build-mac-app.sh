#!/bin/bash
# Builds Atrium.app (a native window around http://localhost:3333) and installs
# it in /Applications (or ~/Applications if that isn't writable).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$REPO/desktop/build"
APP="$BUILD/Atrium.app"
rm -rf "$BUILD" && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -O -o "$APP/Contents/MacOS/Atrium" "$REPO/desktop/AtriumApp.swift" \
  -framework AppKit -framework WebKit

# Icon: 1024px master -> .icns. The file name carries a hash of the icon, so
# when the icon changes macOS sees a new file and drops its cached copy.
ICON_NAME="Atrium-$(shasum "$REPO/brand/icon-source.jpg" | cut -c1-8)"
ICONSET="$BUILD/Atrium.iconset"
mkdir -p "$ICONSET"
python3 "$REPO/desktop/make_icon.py" "$BUILD/icon-1024.png"
for s in 16 32 128 256 512; do
  sips -z $s $s "$BUILD/icon-1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z $d $d "$BUILD/icon-1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/$ICON_NAME.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Atrium</string>
  <key>CFBundleDisplayName</key><string>Atrium</string>
  <key>CFBundleIdentifier</key><string>local.atrium.app</string>
  <key>CFBundleExecutable</key><string>Atrium</string>
  <key>CFBundleIconFile</key><string>$ICON_NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$APP" >/dev/null 2>&1

DEST="/Applications"
[[ -w "$DEST" ]] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
rm -rf "$DEST/Atrium.app"
cp -R "$APP" "$DEST/Atrium.app"
echo "$DEST/Atrium.app"
