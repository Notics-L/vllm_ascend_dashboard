import json
import subprocess
import sys
from pathlib import Path

import pytest

from workflow_actions.function_params import (
    build_event,
    normalize_params,
    parse_function_meta,
    resolve_function_meta,
)

SOURCE = '''"""重跑指定 workflow run 中失败的 job。"""

PARAMS = [
    {"name": "run_id", "label": "Run ID", "type": "integer", "required": True},
    {"name": "repo", "type": "select", "options": ["vllm-project/vllm-ascend", {"value": "a/b", "label": "B"}],
     "default": "vllm-project/vllm-ascend"},
    {"name": "debug", "type": "boolean", "default": False},
    {"name": "note", "type": "text"},
]


def handler(event, context):
    return event
'''


def test_parse_description_and_params():
    meta = parse_function_meta(SOURCE)
    assert meta["description"] == "重跑指定 workflow run 中失败的 job。"
    assert [param["name"] for param in meta["params"]] == ["run_id", "repo", "debug", "note"]
    assert meta["params"][0] == {"name": "run_id", "type": "integer", "required": True, "label": "Run ID"}
    assert meta["params"][1]["options"][1] == {"value": "a/b", "label": "B"}
    assert meta["params"][3]["label"] == "note"


def test_resolve_function_meta_prefers_db_config_over_source():
    legacy_source = '"""原说明"""\nRUN_ID = 123\ndef handler(event, context):\n    return RUN_ID\n'
    stored = {
        "quick": True,
        "description": "配置说明",
        "params": normalize_params([{"name": "RUN_ID", "label": "Run ID", "type": "integer", "required": True}]),
    }
    meta = resolve_function_meta(legacy_source, stored)
    assert meta["quick"] is True
    assert meta["description"] == "配置说明"
    assert meta["params"] == [{"name": "RUN_ID", "type": "integer", "required": True, "label": "Run ID"}]


def test_source_without_params_or_with_syntax_error():
    assert parse_function_meta("def handler(event, context):\n    return 1\n") == {"description": None, "params": []}
    assert parse_function_meta("def broken(:\n") == {"description": None, "params": []}


@pytest.mark.parametrize("declaration, message", [
    ("PARAMS = {'name': 'x'}", "列表"),
    ("PARAMS = [{'name': 'bad name'}]", "标识符"),
    ("PARAMS = [{'name': 'x'}, {'name': 'x'}]", "重复"),
    ("PARAMS = [{'name': 'x', 'type': 'date'}]", "类型"),
    ("PARAMS = [{'name': 'x', 'type': 'select'}]", "选项"),
    ("PARAMS = [{'name': 'x', 'type': 'integer', 'default': 'abc'}]", "整数"),
    ("PARAMS = build_params()", "字面量"),
])
def test_malformed_params_are_rejected(declaration, message):
    with pytest.raises(ValueError, match=message):
        parse_function_meta(declaration)


def test_build_event_applies_defaults_and_coerces_values():
    params = parse_function_meta(SOURCE)["params"]
    assert build_event(params, {"run_id": " 48505163662 ", "debug": "true", "extra": 1}) == {
        "run_id": 48505163662, "repo": "vllm-project/vllm-ascend", "debug": True, "extra": 1,
    }
    assert build_event(params, {"run_id": 1, "repo": "a/b", "note": "  keep  "})["note"] == "  keep  "


@pytest.mark.parametrize("event, message", [
    ({}, "Run ID"),
    ({"run_id": ""}, "Run ID"),
    ({"run_id": "12.5"}, "整数"),
    ({"run_id": 1, "repo": "other/repo"}, "可选范围"),
    ({"run_id": 1, "debug": "yes"}, "布尔"),
])
def test_build_event_rejects_invalid_values(event, message):
    params = parse_function_meta(SOURCE)["params"]
    with pytest.raises(ValueError, match=message):
        build_event(params, event)


def test_guest_injects_matching_module_globals_without_overwriting_functions():
    guest_path = Path(__file__).resolve().parents[2] / "backend" / "workflow_actions" / "function_guest.py"
    source = (
        "import json\n"
        "RUN_ID = 100\n"
        "LABEL = 'old'\n"
        "def helper():\n"
        "    return 'safe'\n"
        "def handler(event, context):\n"
        "    return {'run_id': RUN_ID, 'label': LABEL, 'helper': helper(), 'event': event}\n"
    )
    payload = json.dumps({
        "source": source,
        "event": {"RUN_ID": 999, "LABEL": "ready", "helper": "hijack", "json": "hijack", "__name__": "bad"},
        "github_api_url": "https://api.github.com",
        "token_key": "GITHUB_TOKEN",
    }) + "\n"
    proc = subprocess.run(
        [sys.executable, "-I", "-B", str(guest_path)],
        input=payload,
        text=True,
        capture_output=True,
        check=True,
        timeout=10,
    )
    reply = json.loads(proc.stdout.strip())
    assert reply["op"] == "result"
    assert reply["value"]["run_id"] == 999
    assert reply["value"]["label"] == "ready"
    assert reply["value"]["helper"] == "safe"
