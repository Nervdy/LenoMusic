#!/bin/bash
set -euo pipefail
# 将 Leno Headless Sidecar 打包至 desktop/resources/（供 MyGo 按平台内嵌）
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="$(uname -m)"
OS="$(uname -s)"

if [[ "$OS" == "Darwin" ]]; then
  PLAT="darwin-${ARCH}"
  LENO_BIN="$REPO_DIR/macos/work/build/leno"
  VM_BIN="$REPO_DIR/macos/work/build/leno_vm"
  MOD_DIR="$REPO_DIR/macos/work/build/leno_module"
else
  echo "请使用对应平台的构建脚本或 GitHub Actions"
  exit 1
fi

COMMON_DST="$REPO_DIR/desktop/resources/sidecar"
PLAT_DST="$REPO_DIR/desktop/resources/${PLAT}/sidecar"
mkdir -p "$COMMON_DST/plugins" "$PLAT_DST/leno_module"

echo "[1/3] 编译 musicdl_server.lenb"
(cd "$REPO_DIR/sidecar" && "$LENO_BIN" --no-cache -c musicdl_server.leno)
cp "$REPO_DIR/sidecar/musicdl_server.lenb" "$COMMON_DST/musicdl_server.lenb"
cp "$REPO_DIR/plugins/sources.bin" "$COMMON_DST/plugins/sources.bin"
cp "$REPO_DIR/plugins/sources-manifest.json" "$COMMON_DST/plugins/sources-manifest.json"

echo "[2/3] 复制无头 leno_vm 与精简模块（不含 SDL3 图形库，保留 macOS curl 桥接）"
cp "$VM_BIN" "$PLAT_DST/leno_vm"
chmod +x "$PLAT_DST/leno_vm"
for mod in LenoHTTP LenoWeb LenoCrypto LenoCompress LenoMusic LenoResult LenoSys LenoMIME LenoZlib LenoImage; do
  if [[ -d "$MOD_DIR/$mod" ]]; then
    rm -rf "$PLAT_DST/leno_module/$mod"
    cp -R "$MOD_DIR/$mod" "$PLAT_DST/leno_module/$mod"
  fi
done
# macOS ARM64: 统一走系统 /usr/lib/libcurl.4.dylib，并提供纯净无旧签名的 sdl3_native.dylib（内含 l3_curl_setopt_* 桥接）
rm -f "$PLAT_DST/leno_module/LenoWeb/lib/mac/libcurl.dylib"
if [[ -f "$MOD_DIR/LenoSDL3/lib/mac/sdl3_native.dylib" ]]; then
  mkdir -p "$PLAT_DST/leno_module/LenoSDL3/lib/mac"
  SRC_SDL_NATIVE="$MOD_DIR/LenoSDL3/lib/mac/sdl3_native.dylib"
  DST_SDL_NATIVE="$PLAT_DST/leno_module/LenoSDL3/lib/mac/sdl3_native.dylib"
  if lipo -info "$SRC_SDL_NATIVE" 2>/dev/null | grep -q "Architectures in the fat file"; then
    lipo -thin "$ARCH" "$SRC_SDL_NATIVE" -output "$DST_SDL_NATIVE"
  else
    cp "$SRC_SDL_NATIVE" "$DST_SDL_NATIVE"
  fi
  codesign --remove-signature "$DST_SDL_NATIVE" 2>/dev/null || true
  cp "$DST_SDL_NATIVE" "$PLAT_DST/sdl3_native.dylib"
fi

echo "[3/3] 完成: $PLAT_DST"
ls -lh "$COMMON_DST/musicdl_server.lenb" "$PLAT_DST/leno_vm"
