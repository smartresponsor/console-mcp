#!/bin/bash
# Ubuntu native browser-node prerequisites; no account or login policy changes.
set -euo pipefail
usage(){ echo "usage: $0 --check | --install VENDOR_KEY_FILE SHA256" >&2; exit 64; }
[[ $# -eq 1 && $1 == --check || $# -eq 3 && $1 == --install ]] || usage
. /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 && $(dpkg --print-architecture) == amd64 ]] || { echo UNSUPPORTED_PLATFORM >&2; exit 1; }
packages=(xfce4 lightdm lightdm-gtk-greeter xorg dbus-x11 xdotool x11-utils accountsservice microsoft-edge-stable)
qemu_std_vga=false
if command -v lspci >/dev/null && lspci -nn | grep -q 'VGA compatible controller.*\[1234:1111\]'; then
  qemu_std_vga=true
  packages+=("linux-modules-extra-$(uname -r)")
fi
if [[ $1 == --check ]]; then
  missing=0
  for pkg in "${packages[@]}"; do
    if dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -qx 'install ok installed'; then echo "READY $pkg"; else echo "MISSING $pkg"; missing=1; fi
  done
  if $qemu_std_vga && [[ ! -c /dev/dri/card0 ]]; then echo MISSING_DRM; missing=1; fi
  exit "$missing"
fi
[[ $EUID -eq 0 && $3 =~ ^[a-f0-9]{64}$ && -f $2 && ! -L $2 ]] || usage
key=/usr/share/keyrings/microsoft-edge.gpg
source=/etc/apt/sources.list.d/microsoft-edge.sources
actual=$(sha256sum "$2"); [[ ${actual%% *} == "$3" ]] || { echo VENDOR_KEY_PIN_MISMATCH >&2; exit 1; }
if [[ -e $key ]]; then
  [[ -f $key && ! -L $key && $(sha256sum "$key" | cut -d' ' -f1) == "$3" ]] || { echo EXISTING_VENDOR_KEY_MISMATCH >&2; exit 1; }
else
  install -o root -g root -m 0644 "$2" "$key"
fi
if [[ -e $source ]]; then
  [[ -f $source && ! -L $source ]] && grep -qx 'URIs: https://packages.microsoft.com/repos/edge-stable' "$source" && grep -qx 'Signed-By: /usr/share/keyrings/microsoft-edge.gpg' "$source" || { echo EXISTING_VENDOR_SOURCE_MISMATCH >&2; exit 1; }
else
  cat > "$source" <<'EOF'
Types: deb
URIs: https://packages.microsoft.com/repos/edge-stable
Suites: stable
Components: main
Architectures: amd64
Signed-By: /usr/share/keyrings/microsoft-edge.gpg
EOF
fi
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends "${packages[@]}"
if $qemu_std_vga; then modprobe bochs; test -c /dev/dri/card0; fi
# Do not create passwords, change PAM, enable autologin, start a session,
# enroll credentials, run a browser or restart anything on other nodes.
"$0" --check
