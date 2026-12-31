#!/usr/bin/env python3
"""Leno Headless HTTP Sidecar 集成冒烟测试。"""
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
LENO_BIN = REPO / "macos" / "work" / "build" / "leno"
SERVER_SCRIPT = REPO / "sidecar" / "musicdl_server.leno"
TOKEN = "test-secret-token-123"


def http_req(base: str, path: str, method: str = "GET", body=None, token: str | None = TOKEN):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))


def main():
    assert LENO_BIN.exists(), f"未找到 leno 编译器: {LENO_BIN}"
    proc = subprocess.Popen(
        [str(LENO_BIN), str(SERVER_SCRIPT), "--port", "0", "--token", TOKEN],
        cwd=str(REPO),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        line = proc.stdout.readline().strip()
        assert line, f"Sidecar 未输出握手行; stderr={proc.stderr.read()}"
        hello = json.loads(line)
        print("Handshake:", hello)
        assert hello.get("ready") is True, f"Sidecar 启动失败: {hello}"
        assert hello.get("pluginOk") is True, f"插件加载失败: {hello}"
        port = hello["port"]
        base = f"http://127.0.0.1:{port}"

        code, health = http_req(base, "/api/health", token=None)
        assert code == 200 and health["ok"] is True
        print("Health:", health)

        code, unauth = http_req(base, "/api/sources", token=None)
        assert code == 401, f"期望 401，实际 {code}: {unauth}"

        code, sources = http_req(base, "/api/sources")
        assert code == 200 and sources["ok"] is True and len(sources["sources"]) > 0
        print("Sources:", [s["id"] for s in sources["sources"]])

        code, settings = http_req(base, "/api/settings")
        assert code == 200 and settings["ok"] is True

        code, local = http_req(base, "/api/local")
        assert code == 200 and local["ok"] is True
        assert "downloaded" in local and "cached" in local and "history" in local

        code, shut = http_req(base, "/api/shutdown", method="POST", body={})
        assert code == 200 and shut["ok"] is True
        rc = proc.wait(timeout=10)
        assert rc == 0, f"Sidecar 退出码异常: {rc}"
        print("ALL SIDECAR HTTP TESTS PASSED")
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=5)


if __name__ == "__main__":
    main()
