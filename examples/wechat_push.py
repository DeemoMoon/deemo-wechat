"""通过 wechat-push CLI 发送微信 Push 消息的 Python 小封装。

用法（独立脚本）：
    python examples/wechat_push.py "定时提醒：该喝水了"

库用法：
    from wechat_push import wechat_push
    result = wechat_push("文本")
    # result: {"ok": bool, "apiVersion": "1", "via": "socket"|"direct",
    #          "chunks": int, "ownerUserId": str, "code": str, "error": str,
    #          "exit_code": int}
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
BIN_PATH = REPO_ROOT / "bin" / "wechat-push.mjs"


def _command() -> list[str]:
    override = os.environ.get("WECHAT_PUSH_BIN")
    if override:
        return [override]
    node = shutil.which("node") or "node"
    return [node, str(BIN_PATH)]


def wechat_push(text: str, *, timeout: float = 30.0, direct: bool = False, state_dir: str | None = None) -> dict[str, Any]:
    """通过 wechat-push 发送一条 Push，返回统一结果 dict（不抛业务异常）。

    - 自动先走本地扩展接口（Pi 常驻时），不可用回退直连 iLink
    - text 通过 stdin 传递，支持多行/特殊字符
    - 超时返回 {"ok": False, "code": "TIMEOUT", ...}
    """
    args = [*_command(), "--json", "--stdin"]
    if direct:
        args.insert(-1, "--direct")
    env = os.environ.copy()
    if state_dir:
        env["WECHAT_ILINK_STATE_DIR"] = state_dir
    try:
        proc = subprocess.run(
            args,
            input=text,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "apiVersion": "1", "code": "TIMEOUT", "error": "调用 wechat-push 超时", "exit_code": 4}
    except FileNotFoundError as exc:
        return {"ok": False, "apiVersion": "1", "code": "NOT_CONNECTED", "error": f"无法启动 wechat-push: {exc}", "exit_code": 4}

    result: dict[str, Any]
    try:
        result = json.loads(proc.stdout) if proc.stdout.strip() else {}
    except json.JSONDecodeError:
        result = {}
    if not isinstance(result, dict):
        result = {}
    result.setdefault("ok", proc.returncode == 0)
    result.setdefault("apiVersion", "1")
    result["exit_code"] = proc.returncode
    if not result.get("ok"):
        result.setdefault("code", "INVALID_RESPONSE")
        result.setdefault("error", (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[-500:])
    return result


def main(argv: list[str]) -> int:
    direct = "--direct" in argv
    parts = [arg for arg in argv if arg != "--direct"]
    text = " ".join(parts) if parts else sys.stdin.read().rstrip("\r\n")
    if not text:
        print('用法：python examples/wechat_push.py [--direct] "文本"', file=sys.stderr)
        return 2
    result = wechat_push(text, direct=direct)
    if result.get("ok"):
        print(f"已发送（via={result.get('via')}，{result.get('chunks')} 段）")
        return 0
    print(f"发送失败 [{result.get('code')}]：{result.get('error')}", file=sys.stderr)
    return int(result.get("exit_code") or 1)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
