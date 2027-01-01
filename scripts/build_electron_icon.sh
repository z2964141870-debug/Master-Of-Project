#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SOURCE="$ROOT/electron/packaging/starwharf-icon-1024.png"
OUTPUT_ICNS="$ROOT/electron/build/StarWharf.icns"
OUTPUT_PNG="$ROOT/electron/build/StarWharf.png"
ICONSET="$(mktemp -d "${TMPDIR:-/tmp}/starwharf-icon.XXXXXX")/StarWharf.iconset"

cleanup() {
  rm -rf "${ICONSET:h}"
}
trap cleanup EXIT

[[ -f "$SOURCE" ]] || { echo "Missing source icon: $SOURCE" >&2; exit 2; }
mkdir -p "$ICONSET" "${OUTPUT_ICNS:h}"

cp "$SOURCE" "$OUTPUT_PNG"

for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$SOURCE" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$SOURCE" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done

iconutil -c icns "$ICONSET" -o "$OUTPUT_ICNS"
echo "Built $OUTPUT_ICNS and $OUTPUT_PNG"
