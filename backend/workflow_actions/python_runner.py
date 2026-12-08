"""Run with python -m workflow_actions.python_runner on a dedicated Docker worker.

The worker needs the dashboard database connection and a local Python 3.12 slim
image (ACTIONS_PYTHON_IMAGE). User containers receive only source and JSON input.
"""
import asyncio
import json
import logging
import os
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from sqlalchemy import select, update

from infrastructure.clients.github_http import GITHUB_API_URL
from infrastructure.core.github_audit import github_actor, github_audit_writer
from infrastructure.core.github_credentials import GITHUB_TOKEN_KEY
from infrastructure.db.base import SessionLocal
from workflow_actions.function_cron import enqueue_due_functions
from workflow_actions.function_github import GitHubDispatch
from workflow_actions.function_models import FunctionRun

log = logging.getLogger(__name__)
ENTRY = Path(__file__).with_name("function_guest.py").read_text(encoding="utf-8")


async def read_output(stream):
    output = bytearray()
    while block := await stream.read(4096):
        output.extend(block)
        if len(output) > 16384:
            raise ValueError("输出超过 16 KB")
    return output.decode("utf-8", errors="replace")


async def execute(source, event, dispatch):
    name = "action-python-" + uuid4().hex
    image = os.environ.get("ACTIONS_PYTHON_IMAGE", "python:3.12-slim")
    proc = await asyncio.create_subprocess_exec(
        "docker", "run", "--rm", "-i", "--pull=never", "--name", name,
        "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--pids-limit=16", "--ulimit", "cpu=8:8", "--memory=96m", "--memory-swap=96m", "--cpus=0.5",
        "--user=65534:65534", "--log-driver=none", "--ulimit", "nofile=64:64",
        "--entrypoint", "/usr/bin/timeout", image, "-s", "KILL", "180s", "/usr/local/bin/python",
        "-I", "-B", "-c", ENTRY, stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    async def send(message):
        proc.stdin.write(json.dumps(message).encode() + b"\n")
        await proc.stdin.drain()

    async def protocol():
        await send({"source": source, "event": event, "github_api_url": GITHUB_API_URL, "token_key": GITHUB_TOKEN_KEY})
        for _ in range(100):
            line = await proc.stdout.readline()
            if not line:
                return None
            if len(line) > 32768:
                raise ValueError("函数消息超过 32 KB")
            message = json.loads(line)
            if message.get("op") == "result":
                return message["value"]
            try:
                reply = await dispatch(message)
            except (ValueError, PermissionError) as exc:
                reply = {"error": str(exc)}
            except Exception:
                log.exception("GitHub dispatch request failed")
                reply = {"error": "GitHub 请求失败，提交状态未知"}
            await send(reply)
        raise ValueError("单次函数调用请求过多")

    async def communicate():
        value, logs = await asyncio.gather(protocol(), read_output(proc.stderr))
        code = await proc.wait()
        if code in (124, 137, 152):
            raise ValueError("执行超时或达到资源限制")
        if code:
            raise ValueError(logs.strip() or f"Python 退出码 {code}")
        output = json.dumps({"result": value, "logs": logs, "github_runs": dispatch.runs}, ensure_ascii=False)
        if len(output.encode()) > 60000:
            raise ValueError("执行结果过大")
        return output

    try:
        return await asyncio.wait_for(communicate(), 185)
    except TimeoutError as exc:
        raise ValueError("函数执行超时") from exc
    finally:
        if proc.returncode is None:
            with suppress(ProcessLookupError):
                proc.kill()
            cleanup = await asyncio.create_subprocess_exec(
                "docker", "rm", "-f", name, stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            await asyncio.wait_for(cleanup.wait(), 10)


async def process_next():
    now = datetime.now(UTC).replace(tzinfo=None)
    async with SessionLocal() as db:
        await db.execute(update(FunctionRun).where(
            FunctionRun.status == "running", FunctionRun.started_at < now - timedelta(minutes=5),
        ).values(status="failed", output="执行器已中断"))
        row = await db.scalar(select(FunctionRun).where(FunctionRun.status == "queued")
                              .order_by(FunctionRun.id).limit(1).with_for_update(skip_locked=True))
        if row is None:
            await db.commit()
            return False
        row.status, row.started_at = "running", now
        run_id, source, event, username = row.id, row.source, row.event, row.username
        await db.commit()
    dispatch = GitHubDispatch(username)
    actor = github_actor.set(username)
    try:
        async with github_audit_writer("function_runner"):
            output = await execute(source, event, dispatch)
        status = "succeeded"
    except Exception as exc:
        output, status = str(exc)[:16384] or "执行失败", "failed"
        if dispatch.runs:
            output = json.dumps({"error": output, "github_runs": dispatch.runs}, ensure_ascii=False)
    finally:
        github_actor.reset(actor)
    async with SessionLocal() as db:
        await db.execute(update(FunctionRun).where(FunctionRun.id == run_id, FunctionRun.status == "running")
                         .values(status=status, output=output, source="", event={}))
        await db.commit()
    return True


async def run_queue():
    while True:
        try:
            if not await process_next():
                await asyncio.sleep(1)
        except Exception:
            log.exception("Python function worker unavailable")
            await asyncio.sleep(5)


async def schedule_loop():
    while True:
        try:
            await enqueue_due_functions()
        except Exception:
            log.exception("Python function scheduling failed")
        await asyncio.sleep(2)


async def main():
    await asyncio.gather(run_queue(), schedule_loop())


if __name__ == "__main__":
    asyncio.run(main())
