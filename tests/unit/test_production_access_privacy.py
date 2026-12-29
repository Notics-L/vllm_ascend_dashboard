"""Keep deployment instructions and tool defaults independent of real hosts."""

import importlib.util
import re
import sys
from ipaddress import IPv4Address
from pathlib import Path
from unittest.mock import MagicMock

import pytest

ROOT = Path(__file__).resolve().parents[2]
TOOLS = (
    "operations/development/tunnel-production.py",
    "operations/cluster/auto_failover_windows.py",
    "operations/cluster/auto_failover.py",
)


def test_deployment_files_do_not_publish_public_addresses():
    paths = (
        "AGENTS.md",
        "docs/current/production-upgrade-guide.md",
        "docs/current/secret-baseline.md",
        "docs/current/架构演进与运维方案.md",
        "diagnostics/contributor_sync_diagnostic.py",
        "backend/infrastructure/core/config.py",
        "backend/reporting/ci_report_excel.py",
        *TOOLS,
    )
    for path in paths:
        source = (ROOT / path).read_text(encoding="utf-8-sig")
        for line_no, line in enumerate(source.splitlines(), 1):
            for literal in re.findall(r"\b(?:\d{1,3}\.){3}\d{1,3}\b", line):
                try:
                    address = IPv4Address(literal)
                except ValueError:
                    continue
                if address.is_global:
                    pytest.fail(f"Public IP in {path}:{line_no}. Use private configuration.")
    instructions = (ROOT / "AGENTS.md").read_text(encoding="utf-8-sig")
    if re.search(r"(?i)\bssh\s+(?:-\S+|[\w.-]+@)|[~/]\.ssh/|无需跳板", instructions):
        pytest.fail("Remove connection commands and private access details from AGENTS.md")


@pytest.mark.parametrize("path", TOOLS)
def test_legacy_tools_require_private_configuration(monkeypatch, path):
    for name in ("PROD_HOST", "JUMP_HOST", "SSH_KEY", "PROD_PASS", "FAILOVER_REPLICA_PASS", "FAILOVER_DATABASE_URL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setitem(sys.modules, "paramiko", MagicMock())
    spec = importlib.util.spec_from_file_location("legacy_tool", ROOT / path)
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)
    # Never allow a regression to start a real tunnel or failover loop.
    tool.socket = MagicMock()
    tool.subprocess = MagicMock()
    tool.time = MagicMock()
    tool.time.sleep.side_effect = AssertionError("entered polling loop")
    with pytest.raises(RuntimeError, match="configuration|FAILOVER_REPLICA_PASS"):
        (tool.main if hasattr(tool, "main") else tool.run)()
    assert not tool.socket.mock_calls
    assert not tool.subprocess.mock_calls
