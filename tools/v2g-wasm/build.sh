#!/usr/bin/env bash
# Rebuild public/v2g/v2g_din.wasm — DIN 70121 + SupportedAppProtocol EXI decoder for the dashboard.
# Decoder: EVerest libcbv2g (Apache-2.0, https://github.com/EVerest/libcbv2g), built 2026-12-18 from
# commit e837e14d24683f47dca77ac292cdb98d9436de36. v2g_json.c (this folder) writes the decoded structs as JSON.
# Needs clang with the wasm32 target and wasm-ld (Ubuntu: apt install clang lld). No emscripten, no libc.
#   ./build.sh /path/to/libcbv2g
set -euo pipefail
L="${1:?path to a libcbv2g checkout}"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../public/v2g/v2g_din.wasm"
clang --target=wasm32 -O2 -ffreestanding -nostdlib -I"$L/include" \
  -Wl,--no-entry -Wl,--export=v2g_in -Wl,--export=v2g_out -Wl,--export=v2g_decode -Wl,--strip-all -Wl,-z,stack-size=1048576 \
  -o "$OUT" \
  "$L/lib/cbv2g/common/exi_basetypes.c" "$L/lib/cbv2g/common/exi_basetypes_decoder.c" "$L/lib/cbv2g/common/exi_bitstream.c" \
  "$L/lib/cbv2g/common/exi_header.c" "$L/lib/cbv2g/common/exi_types_decoder.c" \
  "$L/lib/cbv2g/din/din_msgDefDatatypes.c" "$L/lib/cbv2g/din/din_msgDefDecoder.c" \
  "$L/lib/cbv2g/app_handshake/appHand_Datatypes.c" "$L/lib/cbv2g/app_handshake/appHand_Decoder.c" \
  "$HERE/v2g_json.c"
echo "wrote $OUT ($(wc -c < "$OUT") bytes) — run tests/v2gExi.test.ts"
