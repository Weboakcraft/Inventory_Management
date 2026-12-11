#!/usr/bin/env bash
#
# Renders every PNG icon the apps need from the two SVGs in frontend/assets.
#
# Why this runs in CI rather than the PNGs being committed: a binary file
# cannot be reviewed in a diff, and the icons are entirely derived from the
# SVGs. Generating them keeps one source of truth, and the geometry can never
# drift between the web icon and the Android one.
#
#   icon.svg           rounded square, for the web icon and the Android
#                      launcher on API 24-25.
#   icon-maskable.svg  full-bleed square with the glyph pulled in, so a
#                      launcher that crops to a circle cannot clip it.
#
# Needs librsvg2-bin. --background-color is what makes a file opaque: both
# Google Play and iOS apply their own mask and a transparent icon comes out
# with dark corners.
#
# Usage: tools/make-icons.sh [web|android|play|all]   (default: all)

set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
assets="$root/frontend/assets"
res="$root/android/app/src/main/res"
BLUE='#155eef'
what="${1:-all}"

if ! command -v rsvg-convert > /dev/null; then
  echo "rsvg-convert is not installed. On Ubuntu: sudo apt-get install -y librsvg2-bin" >&2
  exit 1
fi

render() {  # render <src> <size> <out> [opaque]
  local src="$1" size="$2" out="$3" opaque="${4:-}"
  mkdir -p "$(dirname "$out")"
  if [ -n "$opaque" ]; then
    rsvg-convert -w "$size" -h "$size" -b "$BLUE" "$src" -o "$out"
  else
    rsvg-convert -w "$size" -h "$size" "$src" -o "$out"
  fi
  printf '  %-56s %4sx%-4s %6s bytes\n' "${out#$root/}" "$size" "$size" "$(wc -c < "$out")"
}

if [ "$what" = web ] || [ "$what" = all ]; then
  echo "web / PWA:"
  render "$assets/icon.svg"          192 "$assets/icon-192.png"
  render "$assets/icon.svg"          512 "$assets/icon-512.png"
  render "$assets/icon-maskable.svg" 192 "$assets/icon-maskable-192.png"
  render "$assets/icon-maskable.svg" 512 "$assets/icon-maskable-512.png"
  # iOS rounds the corners itself and refuses alpha, so this one is opaque.
  render "$assets/icon.svg"          180 "$assets/apple-touch-icon.png" opaque
fi

if [ "$what" = android ] || [ "$what" = all ]; then
  echo "android launcher (API 24-25 fall back to these):"
  for pair in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
    d="${pair%%:*}"; px="${pair##*:}"
    render "$assets/icon.svg"          "$px" "$res/mipmap-$d/ic_launcher.png"
    render "$assets/icon-maskable.svg" "$px" "$res/mipmap-$d/ic_launcher_round.png"
  done
fi

if [ "$what" = play ] || [ "$what" = all ]; then
  echo "play store listing:"
  render "$assets/icon.svg" 512 "$root/play/play-icon-512.png" opaque
fi
