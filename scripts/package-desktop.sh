#!/usr/bin/env bash
# Run after npm ci and npm run build:ui. On Intel Macs, also produce an
# Apple Silicon build after the installed Intel control has passed.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p 'require("./package.json").version')
electron=$(node -p 'require("./package-lock.json").packages["node_modules/electron"].version')
host=$(node -p 'process.platform+"-"+process.arch')
platform=$host
if [[ "$host" = darwin-x64 && "${1:-}" = arm64 ]]; then platform=darwin-arm64; fi
case "$platform" in
  darwin-arm64) sha=dc75a922132e76691ab5fbbbd35c57faf0f584752ceb047cdb1cd207b3711eec ;;
  darwin-x64) sha=038b5d278513e9044f99d6848cb6fbe1fdf86665fc6ac620e4f08e8956130352 ;;
  linux-x64) sha=c0970f342bf3d1483195437015f1bb0d319478f6c3d210d538ed21e4222f6a3c ;;
  *) echo "Unsupported build host: $platform" >&2; exit 1 ;;
esac
work=$(mktemp -d)
trap 'echo "Packaging failed at line $LINENO in $platform"' ERR
trap 'rm -rf -- "$work"' EXIT
out="$PWD/dist/release"
mkdir -p "$out"
prefix="HakimiLoongBridge-$version"
nodebin=$(node -p 'process.execPath')
test "$(node -p 'process.versions.node')" = "24.14.1"
fetch() {
  curl --silent --show-error --fail --location --retry 4 --connect-timeout 25 --proto '=https' -o "$2" "$1"
  echo "$3  $2" | shasum -a 256 -c -
}
fetch "https://github.com/electron/electron/releases/download/v$electron/electron-v$electron-$platform.zip" "$work/electron.zip" "$sha"

# Keep the worker and its stdio MCP entry points as ordinary files for Node.
# Only release files are selected. Local projects, config, .git and dist caches stay out.
payload="$work/payload"
mkdir -p "$payload/app/dist" "$payload/bin"
git archive HEAD src/desktop src/backend src/shared skills rules chrome/gemini \
  scripts/bridge-service.mjs scripts/watch-terminal.mjs scripts/wait-job.mjs scripts/setup-pdf.mjs \
  scripts/check-bridge-content.mjs packages/official packages/examples/paper.checklist.json \
  package.json package-lock.json plugin.json | tar -x -C "$payload/app"
cp dist/monitor.html "$payload/app/dist/"
npm ci --prefix "$payload/app" --no-audit --no-fund --omit=dev --ignore-scripts \
  --registry=https://registry.npmjs.org --replace-registry-host=always
if [[ "$host" != "$platform" ]]; then
  # Use the official arm64 distribution. Never ship the build machine's
  # executable or an architecture-specific npm addon in the arm64 DMG.
  addons=$(find "$payload/app" -name '*.node' -print)
  test -z "$addons"
  runtime=node-v24.14.1-darwin-arm64
  fetch "https://nodejs.org/dist/v24.14.1/$runtime.tar.gz" "$work/node.tar.gz" 25495ff85bd89e2d8a24d88566d7e2f827c6b0d3d872b2cebf75371f93fcb1fe
  tar -xzf "$work/node.tar.gz" -C "$work" "$runtime/bin/node" "$runtime/LICENSE"
  nodebin="$work/$runtime/bin/node"
else
  "$nodebin" -e 'require("node:sqlite").DatabaseSync'
fi
cp "$nodebin" "$payload/bin/node"
cp "$(dirname "$nodebin")/../LICENSE" "$payload/bin/LICENSE"
node --input-type=module - "$work" <<'JS'
import {buildTrayIconPng} from "./src/desktop/tray-icon.mjs";
import {mkdirSync,writeFileSync} from "node:fs";
const dir=process.argv[2]+"/Bridge.iconset";
mkdirSync(dir);
for (const n of [16,32,128,256,512]) for (const factor of [1,2])
  writeFileSync(dir+"/icon_"+n+"x"+n+(factor===2?"@2x":"")+".png",buildTrayIconPng("idle",n*factor));
JS

if [[ "$platform" = darwin-* ]]; then
  ditto -x -k "$work/electron.zip" "$work/electron"
  name="HakimiLoong Bridge"
  stage="$work/dmg"
  mkdir "$stage"
  app="$stage/$name.app"
  mv "$work/electron/Electron.app" "$app"
  contents="$app/Contents"
  resources="$contents/Resources"
  rm -f "$resources/default_app.asar"
  cp -R "$payload/." "$resources/"
  cp "$work/electron/LICENSE" "$work/electron/LICENSES.chromium.html" "$resources/"
  iconutil -c icns "$work/Bridge.iconset" -o "$resources/bridge.icns"
  plist="$contents/Info.plist"
  # Electron infers app.isPackaged from the executable's basename. Keep
  # Chromium's helper names, plist entries and the main binary in sync.
  identifier=io.github.sugar0212138.hakimiloongbridge
  mv "$contents/MacOS/Electron" "$contents/MacOS/$name"
  plutil -replace CFBundleExecutable -string "$name" "$plist"
  for helper in "$contents/Frameworks/Electron Helper"*.app; do
    original=$(basename "$helper" .app)
    renamed="$name${original#Electron}"
    info="$helper/Contents/Info.plist"
    suffix=$(echo "${original#Electron Helper}" | tr -cd '[:alnum:]')
    mv "$helper/Contents/MacOS/$original" "$helper/Contents/MacOS/$renamed"
    plutil -replace CFBundleExecutable -string "$renamed" "$info"
    plutil -replace CFBundleName -string "$renamed" "$info"
    plutil -replace CFBundleIdentifier -string "$identifier.helper${suffix:+.$suffix}" "$info"
    mv "$helper" "$contents/Frameworks/$renamed.app"
  done
  plutil -replace CFBundleDisplayName -string "$name" "$plist"
  plutil -replace CFBundleName -string "$name" "$plist"
  plutil -replace CFBundleIdentifier -string "$identifier" "$plist"
  plutil -replace CFBundleIconFile -string bridge.icns "$plist"
  plutil -replace CFBundleShortVersionString -string "$version" "$plist"
  plutil -replace CFBundleVersion -string "$version" "$plist"
  codesign --force --sign - --timestamp=none "$resources/bin/node"
  codesign --force --deep --sign - --timestamp=none "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
  ln -s /Applications "$stage/Applications"
  dmg="$out/$prefix-macOS-${platform#darwin-}.dmg"
  hdiutil create -ov -volname "$name" -srcfolder "$stage" -format UDZO "$dmg"
  hdiutil verify "$dmg"
  mkdir "$work/mount"
  hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$work/mount"
  ditto "$work/mount/$name.app" "$work/Installed Bridge.app"
  hdiutil detach "$work/mount"
  codesign --verify --deep --strict "$work/Installed Bridge.app"
  installed="$work/Installed Bridge.app/Contents"
  if [[ "$platform" = darwin-arm64 ]]; then
    for file in "$installed/MacOS/$name" "$installed/Resources/bin/node" \
                "$installed/Frameworks/Electron Framework.framework/Electron Framework" \
                "$installed/Frameworks/"*Helper*.app/Contents/MacOS/*; do
      lipo "$file" -verify_arch arm64
    done
    codesign --verify --strict "$installed/Resources/bin/node"
  fi
  if [[ "$platform" = "$host" ]]; then
    node scripts/smoke-desktop.mjs "$installed/MacOS/$name"
  else
    diff -qr "$2" "$installed/Resources/app"
  fi
  if [[ "$platform" = darwin-x64 ]]; then
    bash scripts/package-desktop.sh arm64 "$installed/Resources/app"
  fi
  exit 0
fi

debroot="$work/deb"
app="$debroot/opt/hakimiloong-bridge"
mkdir -p "$app" "$debroot/DEBIAN" "$debroot/usr/share/applications" "$debroot/usr/share/icons/hicolor/256x256/apps"
unzip -q "$work/electron.zip" -d "$app"
rm -f "$app/resources/default_app.asar"
mv "$app/electron" "$app/hakimiloong-bridge"
cp -R "$payload/." "$app/resources/"
icon=hakimiloong-bridge
desktop="$debroot/usr/share/applications/$icon.desktop"
cp "$work/Bridge.iconset/icon_256x256.png" "$debroot/usr/share/icons/hicolor/256x256/apps/$icon.png"
cat > "$desktop" <<EOF
[Desktop Entry]
Type=Application
Name=HakimiLoong Bridge
Exec=/opt/$icon/$icon
Icon=$icon
Terminal=false
Categories=Development;
EOF
cat > "$debroot/DEBIAN/control" <<EOF
Package: $icon
Version: $version
Section: devel
Priority: optional
Architecture: amd64
Maintainer: HakimiLoong Bridge <Sugar0212138@users.noreply.github.com>
Depends: libgtk-3-0t64, libnss3, libasound2t64, libxss1, libgbm1, libatk-bridge2.0-0t64, libxkbcommon0, libx11-xcb1, libnotify4, libxrandr2, libxfixes3, libxcomposite1, libxdamage1, libcups2t64
Recommends: git
Description: Desktop workspace for Codex, Antigravity and Gemini
EOF
# Noble restricts unprivileged user namespaces. Grant this only to the
# root-owned installed binary, without a setuid helper or global sysctl change.
chmod 0755 "$app/chrome-sandbox" "$app/$icon"
mkdir -p "$debroot/etc/apparmor.d"
cat > "$debroot/etc/apparmor.d/$icon" <<EOF
abi <abi/4.0>,
include <tunables/global>
/opt/$icon/$icon flags=(unconfined) {
  userns,
  include if exists <local/$icon>
}
EOF
echo "/etc/apparmor.d/$icon" > "$debroot/DEBIAN/conffiles"
cat > "$debroot/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
profile=/etc/apparmor.d/hakimiloong-bridge
if [ "$1" = configure ] && [ -f "$profile" ] && command -v aa-enabled >/dev/null && aa-enabled -q; then
  apparmor_parser -r "$profile"
fi
EOF
cat > "$debroot/DEBIAN/prerm" <<'EOF'
#!/bin/sh
set -e
profile=/etc/apparmor.d/hakimiloong-bridge
if [ "$1" = remove ] && [ -f "$profile" ] && command -v aa-enabled >/dev/null && aa-enabled -q; then
  apparmor_parser -R "$profile" || echo "AppArmor profile was not loaded" >&2
fi
EOF
chmod 755 "$debroot/DEBIAN/postinst" "$debroot/DEBIAN/prerm"
deb="$out/$prefix-ubuntu-24.04-amd64.deb"
dpkg-deb --root-owner-group -Zxz -z2 --build "$debroot" "$deb"
