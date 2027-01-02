#!/usr/bin/env python3
"""Leno Headless HTTP Sidecar 离线集成冒烟测试（隔离 HOME/配置/下载目录）。"""
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SERVER_SCRIPT = REPO / "sidecar" / "musicdl_server.leno"
TOKEN = "test-secret-token-123"


def resolve_leno_bin() -> Path:
    env_bin = os.environ.get("LENO_BIN", "").strip()
    if env_bin:
        p = Path(env_bin)
        if p.exists():
            return p
    candidates = [
        REPO / "macos" / "work" / "build" / "leno",
        REPO / "win_leno" / "build" / "leno.exe",
    ]
    for c in candidates:
        if c.exists():
            return c
    found = shutil.which("leno")
    if found:
        return Path(found)
    raise AssertionError(f"未找到 leno 编译器，可设置 LENO_BIN 环境变量（已查 {candidates}）")


def http_req(
    base: str,
    path: str,
    method: str = "GET",
    body=None,
    raw_body: bytes | None = None,
    token: str | None = TOKEN,
):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if raw_body is not None:
        data = raw_body
    else:
        data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"raw": raw}
        return e.code, parsed


def read_handshake_with_timeout(proc: subprocess.Popen, timeout_sec: float = 15.0) -> dict:
    q: queue.Queue[str] = queue.Queue()

    def _reader():
        assert proc.stdout is not None
        for line in proc.stdout:
            s = line.strip()
            if s.startswith("{"):
                q.put(s)
                break
        # 持续排空后续 stdout，防止子进程管道写满阻塞
        for _ in proc.stdout:
            pass

    t = threading.Thread(target=_reader, daemon=True)
    t.start()
    try:
        line = q.get(timeout=timeout_sec)
    except queue.Empty:
        stderr_txt = ""
        if proc.poll() is not None and proc.stderr is not None:
            stderr_txt = proc.stderr.read()
        raise AssertionError(f"等待 Sidecar 握手超时（{timeout_sec}s）; stderr={stderr_txt}")
    return json.loads(line)


def main():
    leno_bin = resolve_leno_bin()

    with tempfile.TemporaryDirectory(prefix="lenomusic_sidecar_test_") as tmp:
        tmp_path = Path(tmp)
        out_dir = tmp_path / "downloads"
        cache_dir = out_dir / "试听缓存"
        lrc_tmp_dir = cache_dir / "_lrc_tmp"
        out_dir.mkdir(parents=True, exist_ok=True)
        cache_dir.mkdir(parents=True, exist_ok=True)
        lrc_tmp_dir.mkdir(parents=True, exist_ok=True)

        # 构造本地文件场景（含：正常歌名、空歌手尾横杠、歌名自带 " - "、试听缓存文件、残留 _lrc_tmp）
        (out_dir / "晴天 - 周杰伦.flac").write_bytes(b"fLaC" + b"\x00" * 2048)
        (out_dir / "无歌手 - .mp3").write_bytes(b"ID3" + b"\x00" * 2048)
        (out_dir / "A - B - 周杰伦.flac").write_bytes(b"fLaC" + b"\x00" * 2048)
        (cache_dir / "试听曲 - 歌手C.mp3").write_bytes(b"ID3" + b"\x00" * 2048)
        (lrc_tmp_dir / "stale.lrc").write_text("[00:00.00]stale", encoding="utf-8")

        env = os.environ.copy()
        env["HOME"] = str(tmp_path)
        env["XDG_CONFIG_HOME"] = str(tmp_path / "config")
        env["APPDATA"] = str(tmp_path / "appdata")
        env["LOCALAPPDATA"] = str(tmp_path / "localappdata")

        proc = subprocess.Popen(
            [
                str(leno_bin),
                str(SERVER_SCRIPT),
                "--port",
                "0",
                "--token",
                TOKEN,
                "--outdir",
                str(out_dir),
                "--cachedir",
                str(cache_dir),
            ],
            cwd=str(REPO),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        try:
            hello = read_handshake_with_timeout(proc, timeout_sec=15.0)
            print("Handshake:", hello)
            assert hello.get("ready") is True, f"Sidecar 启动失败: {hello}"
            assert hello.get("pluginOk") is True, f"插件加载失败: {hello}"
            port = hello["port"]
            base = f"http://127.0.0.1:{port}"

            # 1. 健康检查（免鉴权）与未鉴权拦截
            code, health = http_req(base, "/api/health", token=None)
            assert code == 200 and health["ok"] is True, f"health failed: {code} {health}"
            print("Health:", health)

            code, unauth = http_req(base, "/api/sources", token=None)
            assert code == 401, f"期望 401，实际 {code}: {unauth}"

            code, sources = http_req(base, "/api/sources")
            assert code == 200 and sources["ok"] is True and len(sources["sources"]) > 0
            print("Sources:", [s["id"] for s in sources["sources"]])

            # 2. 畸形 JSON 必须返回 400（不能静默吞错返 200）
            for ep, m in [
                ("/api/settings", "PUT"),
                ("/api/search", "POST"),
                ("/api/import/parse", "POST"),
                ("/api/track/url", "POST"),
                ("/api/library/scan", "POST"),
            ]:
                code, bad = http_req(base, ep, method=m, raw_body=b"{not-json")
                assert code == 400 and bad.get("ok") is False, f"{m} {ep} 畸形 JSON 期望 400，实际 {code}: {bad}"

            # 3. GET / PUT /api/settings 持久化校验
            code, settings = http_req(base, "/api/settings")
            assert code == 200 and settings["ok"] is True

            code, updated = http_req(
                base,
                "/api/settings",
                method="PUT",
                body={"limit": 30, "nameorder": "name_artist", "lyricmode": "orig", "cover": False},
            )
            assert code == 200 and updated["ok"] is True, f"PUT settings failed: {code} {updated}"
            assert updated["settings"]["limit"] == 30
            assert updated["settings"]["lyricmode"] == "orig"
            assert updated["settings"]["cover"] is False

            # 4. /api/local：排除 cachedir 与 _lrc_tmp + 空歌手不越界丢歌 + 最后一处 " - " 切分
            code, local = http_req(base, "/api/local")
            assert code == 200 and local["ok"] is True
            dl_names = {item["filename"]: item for item in local["downloaded"]}
            cache_names = {item["filename"]: item for item in local["cached"]}
            assert "晴天 - 周杰伦.flac" in dl_names
            assert "无歌手 - .mp3" in dl_names, f"空歌手文件被越界丢弃: {dl_names}"
            assert dl_names["无歌手 - .mp3"]["name"] == "无歌手"
            assert dl_names["无歌手 - .mp3"]["artist"] == ""
            assert dl_names["A - B - 周杰伦.flac"]["name"] == "A - B"
            assert dl_names["A - B - 周杰伦.flac"]["artist"] == "周杰伦"
            assert "试听曲 - 歌手C.mp3" not in dl_names, f"cachedir 文件污染了 downloaded: {dl_names}"
            assert "试听曲 - 歌手C.mp3" in cache_names, f"cachedir 未扫到试听曲: {cache_names}"

            # 切到 artist_name 顺序后重新校验切分
            code, _ = http_req(base, "/api/settings", method="PUT", body={"nameorder": "artist_name"})
            assert code == 200
            code, local_rev = http_req(base, "/api/local")
            dl_rev = {item["filename"]: item for item in local_rev["downloaded"]}
            assert dl_rev["晴天 - 周杰伦.flac"]["name"] == "周杰伦"
            assert dl_rev["晴天 - 周杰伦.flac"]["artist"] == "晴天"

            # 5. /api/import/parse：CSV / M3U / TXT 自动识别（含 format="" 与 format="auto"）
            csv_text = "歌名,歌手,专辑,时长(秒)\n晴天,周杰伦,叶惠美,269\n夜曲,周杰伦,十一月的萧邦,226\n"
            for fmt_val in [None, "auto", ""]:
                payload = {"text": csv_text} if fmt_val is None else {"text": csv_text, "format": fmt_val}
                code, imp_csv = http_req(base, "/api/import/parse", method="POST", body=payload)
                assert code == 200 and imp_csv["ok"] is True, f"CSV import failed ({fmt_val}): {imp_csv}"
                assert len(imp_csv["items"]) == 2, f"CSV 未按表头解析 ({fmt_val}): {imp_csv}"
                assert imp_csv["items"][0]["name"] == "晴天" and imp_csv["items"][0]["artist"] == "周杰伦"
                assert imp_csv["items"][0]["album"] == "叶惠美" and imp_csv["items"][0]["duration"] == "269"

            m3u_text = "#EXTM3U\n#EXTINF:269,周杰伦 - 晴天\n晴天.flac\n#EXTINF:226,周杰伦 - 夜曲\n夜曲.mp3\n"
            code, imp_m3u = http_req(base, "/api/import/parse", method="POST", body={"text": m3u_text, "format": "auto"})
            assert code == 200 and imp_m3u["ok"] is True
            assert len(imp_m3u["items"]) == 2, f"M3U 未正确解析: {imp_m3u}"
            assert imp_m3u["items"][0]["name"] == "晴天" and imp_m3u["items"][0]["artist"] == "周杰伦"

            txt_text = "晴天 - 周杰伦 | 叶惠美 | 269\n后来 - 刘若英 | 我等你 | 341\n"
            code, imp_txt = http_req(base, "/api/import/parse", method="POST", body={"text": txt_text})
            assert code == 200 and imp_txt["ok"] is True and len(imp_txt["items"]) == 2
            assert imp_txt["items"][1]["name"] == "后来" and imp_txt["items"][1]["artist"] == "刘若英"

            # 6. /api/track/url：空 src 回落 kuwo、返回 headers 与 coverUrl、默认不发外网封面请求
            code, turl = http_req(
                base,
                "/api/track/url",
                method="POST",
                body={"src": "", "id": "fake-id", "url": "https://example.com/test.flac"},
            )
            assert code == 200 and turl["ok"] is True
            assert turl["url"] == "https://example.com/test.flac"
            assert isinstance(turl.get("headers"), list) and len(turl["headers"]) > 0
            assert "coverUrl" in turl and turl["coverUrl"] == ""

            # 7. /api/downloads/one 已下线，必须明确返回 410
            code, gone = http_req(base, "/api/downloads/one", method="POST", body={"id": "1"})
            assert code == 410 and gone.get("ok") is False, f"期望 410，实际 {code}: {gone}"

            # 8. 正常优雅关闭
            code, shut = http_req(base, "/api/shutdown", method="POST", body={})
            assert code == 200 and shut["ok"] is True
            rc = proc.wait(timeout=10)
            assert rc == 0, f"Sidecar 退出码异常: {rc}"
            print("ALL SIDECAR HTTP TESTS PASSED")
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)


if __name__ == "__main__":
    main()
