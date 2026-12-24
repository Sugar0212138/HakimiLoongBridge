#!/usr/bin/env bash
# This installs and purges the package only on an isolated hosted runner.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${BRIDGE_RUNNER:-}" = github-hosted
. /etc/os-release
test "$VERSION_ID" = 24.04
trap 'echo "Ubuntu verification failed at line $LINENO"' ERR
sudo apt-get install -y ./dist/release/*.deb
name=hakimiloong-bridge
exe="/opt/$name/$name"
test "$(stat -c '%U:%G:%a' "$exe")" = root:root:755
test ! -u "/opt/$name/chrome-sandbox"
sudo apparmor_parser -Q "/etc/apparmor.d/$name"
desktop-file-validate "/usr/share/applications/$name.desktop"
echo "Running installed deb"
xvfb-run -a node scripts/smoke-desktop.mjs "$exe"
sudo apt-get purge -y "$name"
test ! -e "$exe"
test ! -e "/etc/apparmor.d/$name"
echo "Running extracted AppImage"
mkdir -p "$RUNNER_TEMP/test image"
(cd "$RUNNER_TEMP/test image" && "$GITHUB_WORKSPACE"/dist/release/*.AppImage --appimage-extract >/dev/null)
xvfb-run -a node scripts/smoke-desktop.mjs "$RUNNER_TEMP/test image/squashfs-root/AppRun"
