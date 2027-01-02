#!/bin/bash
set -euo pipefail
# 将 Leno Headless Sidecar 打包至 desktop/resources/（供 MyGo 按平台内嵌）
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RAW_ARCH="$(uname -m)"
OS="$(uname -s)"

case "$RAW_ARCH" in
  x86_64) GOARCH="amd64" ;;
  arm64|aarch64) GOARCH="arm64" ;;
  *) echo "不支持的架构: $RAW_ARCH" >&2; exit 1 ;;
esac

if [[ "$OS" == "Darwin" ]]; then
  PLAT="darwin-${GOARCH}"
  LENO_BIN="$REPO_DIR/macos/work/build/leno"
  VM_BIN="$REPO_DIR/macos/work/build/leno_vm"
  MOD_DIR="$REPO_DIR/macos/work/build/leno_module"
else
  echo "请使用对应平台的构建脚本或 GitHub Actions" >&2
  exit 1
fi

COMMON_DST="$REPO_DIR/desktop/resources/sidecar"
PLAT_DST="$REPO_DIR/desktop/resources/${PLAT}/sidecar"

echo "[1/4] 清空并重建目标资源目录（防止 downloads/_lrc_tmp 等脏文件残留）"
rm -rf "$COMMON_DST" "$PLAT_DST"
mkdir -p "$COMMON_DST/plugins" "$PLAT_DST/leno_module"

echo "[2/4] 检查并编译 musicdl_server.lenb"
"$LENO_BIN" --check "$REPO_DIR/sidecar/musicdl_server.leno"
(cd "$REPO_DIR/sidecar" && "$LENO_BIN" --no-cache -c musicdl_server.leno)
cp "$REPO_DIR/sidecar/musicdl_server.lenb" "$COMMON_DST/musicdl_server.lenb"
cp "$REPO_DIR/plugins/sources.bin" "$COMMON_DST/plugins/sources.bin"
cp "$REPO_DIR/plugins/sources-manifest.json" "$COMMON_DST/plugins/sources-manifest.json"

echo "[3/4] 复制无头 leno_vm 与净化后的 macOS 模块（剔除 test/examples/native 与异平台二进制）"
cp "$VM_BIN" "$PLAT_DST/leno_vm"
chmod +x "$PLAT_DST/leno_vm"

for mod in LenoHTTP LenoWeb LenoCrypto LenoCompress LenoMusic LenoResult LenoSys LenoMIME LenoZlib LenoImage; do
  if [[ -d "$MOD_DIR/$mod" ]]; then
    DST_MOD="$PLAT_DST/leno_module/$mod"
    cp -R "$MOD_DIR/$mod" "$DST_MOD"
    # 剔除测试、示例、源码、版本库缓存及异平台二进制
    find "$DST_MOD" -depth \( \
      -name "test" -o -name "tests" -o -name "examples" -o -name "native" \
      -o -name ".git" -o -name ".lenocache" -o -name ".DS_Store" \
      -o -path "*/lib/win" -o -path "*/lib/linux" -o -path "*/lib/android" \
    \) -exec rm -rf {} +
    find "$DST_MOD" -type f \( -name "*.dll" -o -name "*.so" -o -name "*.exe" \) -delete
  fi
done

# macOS: 统一走系统 /usr/lib/libcurl.4.dylib，并对 sdl3_native.dylib（内含 l3_curl_setopt_* 桥接）做瘦身与 ad-hoc 重签
rm -f "$PLAT_DST/leno_module/LenoWeb/lib/mac/libcurl.dylib"
if [[ -f "$MOD_DIR/LenoSDL3/lib/mac/sdl3_native.dylib" ]]; then
  mkdir -p "$PLAT_DST/leno_module/LenoSDL3/lib/mac"
  SRC_SDL_NATIVE="$MOD_DIR/LenoSDL3/lib/mac/sdl3_native.dylib"
  DST_SDL_NATIVE="$PLAT_DST/leno_module/LenoSDL3/lib/mac/sdl3_native.dylib"
  if lipo -info "$SRC_SDL_NATIVE" 2>/dev/null | grep -q "Architectures in the fat file"; then
    lipo -thin "$RAW_ARCH" "$SRC_SDL_NATIVE" -output "$DST_SDL_NATIVE"
  else
    cp "$SRC_SDL_NATIVE" "$DST_SDL_NATIVE"
  fi
  codesign --remove-signature "$DST_SDL_NATIVE" 2>/dev/null || true
  codesign --force --sign - "$DST_SDL_NATIVE"
  cp "$DST_SDL_NATIVE" "$PLAT_DST/sdl3_native.dylib"
  codesign --force --sign - "$PLAT_DST/sdl3_native.dylib"
fi

# 同时对其它 macOS 原生 dylib 统一做 ad-hoc 签名，保障 Apple Silicon AMFI 校验通过
find "$PLAT_DST/leno_module" -type f -name "*.dylib" -exec codesign --force --sign - {} \;
codesign --force --sign - "$PLAT_DST/leno_vm"

echo "[4/4] 运行独立打包产物握手冒烟验证"
SMOKE_TMP="$(mktemp -d)"
trap 'rm -rf "$SMOKE_TMP"' EXIT
python3 - "$PLAT_DST/leno_vm" "$COMMON_DST/musicdl_server.lenb" "$COMMON_DST/plugins/sources.bin" "$PLAT_DST" "$SMOKE_TMP" <<'PY'
import json, os, select, subprocess, sys, urllib.request

vm, lenb, plug, workdir, tmpdir = sys.argv[1:6]
tok = "build-smoke-token"
env = os.environ.copy()
env["HOME"] = tmpdir
env["XDG_CONFIG_HOME"] = os.path.join(tmpdir, "config")
proc = subprocess.Popen(
    [vm, lenb, "--port", "0", "--token", tok, "--plugin", plug, "--outdir", os.path.join(tmpdir, "downloads")],
    cwd=workdir, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
)
try:
    r, _, _ = select.select([proc.stdout], [], [], 15)
    if not r:
        raise RuntimeError("packaged leno_vm handshake timed out")
    line = proc.stdout.readline().strip()
    if not line:
        raise RuntimeError(f"packaged leno_vm produced no handshake: {proc.stderr.read()}")
    h = json.loads(line)
    assert h.get("ready") is True and h.get("pluginOk") is True and h.get("port", 0) > 0, f"invalid handshake: {h}"
    base = f"http://127.0.0.1:{h['port']}"
    with urllib.request.urlopen(base + "/api/health", timeout=5) as resp:
        assert resp.status == 200
    req = urllib.request.Request(
        base + "/api/shutdown", data=b"{}",
        headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        assert resp.status == 200
    rc = proc.wait(timeout=10)
    assert rc == 0, f"unexpected exit code: {rc}"
    print("Packaged sidecar smoke OK:", h)
finally:
    if proc.poll() is None:
        proc.kill()
        proc.wait(timeout=5)
PY

echo "完成: $PLAT_DST"
du -sh "$COMMON_DST" "$PLAT_DST"
ls -lh "$COMMON_DST/musicdl_server.lenb" "$PLAT_DST/leno_vm"
