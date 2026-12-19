"""P2-C 仓库作用域解析测试。"""
from release_management.gate_service import resolve_config
from release_management.repo_scope import filter_rules_by_scope, rule_scope_rank


def _rule(**kwargs):
    base = {
        "left_component": "torch",
        "right_component": "triton",
        "relation": "tested_with",
        "left_constraint": None,
        "right_constraint": "==3.1.0",
        "repo_owner": None,
        "repo_name": None,
    }
    base.update(kwargs)
    return base


def test_rule_scope_rank_global_org_repo():
    assert rule_scope_rank(_rule(), "owner", "repo") == 1
    assert rule_scope_rank(_rule(repo_owner="owner"), "owner", "repo") == 2
    assert rule_scope_rank(_rule(repo_owner="owner", repo_name="repo"), "owner", "repo") == 3


def test_rule_scope_rank_mismatch():
    assert rule_scope_rank(_rule(repo_owner="other"), "owner", "repo") == 0
    assert rule_scope_rank(_rule(repo_owner="owner", repo_name="other"), "owner", "repo") == 0
    assert rule_scope_rank(_rule(repo_name="repo"), "owner", "repo") == 0


def test_filter_rules_by_scope_prefers_specific():
    rules = [
        _rule(rule_name="global", repo_owner=None, repo_name=None),
        _rule(rule_name="org", repo_owner="owner", repo_name=None),
        _rule(rule_name="repo", repo_owner="owner", repo_name="repo"),
        _rule(rule_name="other-repo", repo_owner="other", repo_name="x"),
    ]
    filtered = filter_rules_by_scope(rules, "owner", "repo")
    assert [item["rule_name"] for item in filtered] == ["repo"]


def test_filter_rules_by_scope_keeps_distinct_identity():
    rules = [
        _rule(rule_name="global", right_component="triton"),
        _rule(rule_name="repo", repo_owner="owner", repo_name="repo"),
        _rule(rule_name="other", right_component="cann"),
    ]
    filtered = filter_rules_by_scope(rules, "owner", "repo")
    names = {item["rule_name"] for item in filtered}
    assert names == {"repo", "other"}


def test_gate_priority_repo_workflow_branch():
    configs = [
        {"id": 1, "repo_owner": None, "repo_name": None, "workflow_id": None, "branch_pattern": "", "mode": "warn"},
        {"id": 2, "repo_owner": "owner", "repo_name": "repo", "workflow_id": None, "branch_pattern": "", "mode": "off"},
        {"id": 3, "repo_owner": "owner", "repo_name": None, "workflow_id": None, "branch_pattern": "", "mode": "off"},
        {"id": 4, "repo_owner": None, "repo_name": None, "workflow_id": 10, "branch_pattern": "", "mode": "block"},
        {"id": 5, "repo_owner": "owner", "repo_name": "repo", "workflow_id": 10, "branch_pattern": "", "mode": "warn"},
        {"id": 6, "repo_owner": "owner", "repo_name": "repo", "workflow_id": 10, "branch_pattern": "release/*", "mode": "block"},
    ]
    assert resolve_config(configs, 10, "release/1.0", "owner", "repo")["config_id"] == 6
    assert resolve_config(configs, 10, "main", "owner", "repo")["config_id"] == 5
    assert resolve_config(configs, 20, "main", "owner", "repo")["config_id"] == 2
    assert resolve_config(configs, 10, "main", "other", "x")["config_id"] == 4
    assert resolve_config(configs, 30, "main", "other", "x")["config_id"] == 1


def test_gate_without_repo_still_uses_workflow_priority():
    configs = [
        {"id": 1, "workflow_id": None, "branch_pattern": "", "mode": "warn"},
        {"id": 2, "workflow_id": 10, "branch_pattern": "", "mode": "block"},
    ]
    assert resolve_config(configs, 10, "main")["config_id"] == 2
    assert resolve_config(configs, 20, "main")["config_id"] == 1
