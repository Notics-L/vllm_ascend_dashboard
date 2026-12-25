"""Unit tests for GitHub webhook parsing and signature verification."""
import asyncio
import hmac
from hashlib import sha256

from release_management.webhook_service import (
    apply_active_exemptions,
    apply_branch_block_policy,
    extract_webhook_event,
    publish_results,
    render_summary_markdown,
    verify_signature,
)


def _repo_payload(**extra):
    payload = {"repository": {"full_name": "vllm-project/vllm-ascend"}}
    payload.update(extra)
    return payload


class TestExtractWebhookEvent:
    def test_pull_request_opened(self):
        payload = _repo_payload(
            action="opened",
            number=42,
            pull_request={"head": {"sha": "abc123", "ref": "feat/x"}},
            sender={"login": "alice"},
        )
        event = extract_webhook_event("pull_request", payload)
        assert event is not None
        assert event["kind"] == "pull_request"
        assert event["commit_sha"] == "abc123"
        assert event["branch"] == "feat/x"
        assert event["pr_number"] == 42
        assert event["sender"] == "alice"

    def test_pull_request_ignored_action(self):
        payload = _repo_payload(
            action="closed",
            pull_request={"head": {"sha": "abc123", "ref": "feat/x"}},
        )
        assert extract_webhook_event("pull_request", payload) is None

    def test_push_event(self):
        payload = _repo_payload(
            after="def456",
            ref="refs/heads/main",
            sender={"login": "bob"},
        )
        event = extract_webhook_event("push", payload)
        assert event is not None
        assert event["kind"] == "push"
        assert event["commit_sha"] == "def456"
        assert event["branch"] == "main"
        assert event["pr_number"] is None

    def test_push_deleted_branch_ignored(self):
        payload = _repo_payload(after="def456", ref="refs/heads/gone", deleted=True)
        assert extract_webhook_event("push", payload) is None

    def test_push_zero_sha_ignored(self):
        payload = _repo_payload(after="0" * 40, ref="refs/heads/main")
        assert extract_webhook_event("push", payload) is None

    def test_unsupported_event(self):
        assert extract_webhook_event("issues", _repo_payload()) is None

    def test_missing_repository(self):
        assert extract_webhook_event("push", {"after": "abc", "ref": "refs/heads/x"}) is None

    def test_pull_request_labels_extracted(self):
        payload = _repo_payload(
            action="opened",
            number=1,
            pull_request={
                "head": {"sha": "a", "ref": "b"},
                "labels": [{"name": "compat-exempt"}],
            },
        )
        event = extract_webhook_event("pull_request", payload)
        assert event is not None
        assert event["labels"] == ["compat-exempt"]


class TestVerifySignature:
    def test_valid_signature(self):
        secret = "s3cr3t"
        body = b'{"action": "opened"}'
        signature = "sha256=" + hmac.new(secret.encode(), body, sha256).hexdigest()
        assert verify_signature(secret, body, signature) is True

    def test_invalid_signature(self):
        assert verify_signature("s3cr3t", b"body", "sha256=deadbeef") is False

    def test_missing_signature(self):
        assert verify_signature("s3cr3t", b"body", None) is False

    def test_empty_secret_is_rejected(self):
        assert verify_signature("", b"body", "sha256=deadbeef") is False


class TestActiveExemptions:
    def _gate(self):
        return {"decision": "block", "mode": "block", "reason": "存在阻断项"}

    def test_no_exemption_keeps_block(self):
        assert apply_active_exemptions(self._gate(), [])["decision"] == "block"

    def test_matching_exemption_downgrades(self):
        exemptions = [{
            "id": "e1",
            "reason": "已知问题",
            "expires_at": "2026-01-01T00:00:00+00:00",
        }]
        result = apply_active_exemptions(self._gate(), exemptions)
        assert result["decision"] == "warn"
        assert result["exempted"] is True
        assert "已知问题" in result["reason"]


class TestBranchBlockPolicy:
    def _gate(self):
        return {"decision": "block", "mode": "block", "reason": "存在阻断项"}

    def test_main_branch_keeps_block(self):
        result = apply_branch_block_policy(self._gate(), "main", ["main", "release/*"])
        assert result["decision"] == "block"

    def test_release_branch_keeps_block(self):
        result = apply_branch_block_policy(self._gate(), "release/v0.32", ["main", "release/*"])
        assert result["decision"] == "block"

    def test_feature_branch_downgrades_to_warn(self):
        result = apply_branch_block_policy(self._gate(), "feat/x", ["main", "release/*"])
        assert result["decision"] == "warn"
        assert "降级" in result["reason"]

    def test_empty_patterns_keep_block(self):
        result = apply_branch_block_policy(self._gate(), "feat/x", [])
        assert result["decision"] == "block"

    def test_warn_gate_unchanged(self):
        gate = {"decision": "warn", "reason": "仅告警"}
        assert apply_branch_block_policy(gate, "feat/x", ["main"])["decision"] == "warn"


class _FakeGithub:
    def __init__(self):
        self.check_runs = []
        self.comments = []

    async def create_check_run(self, **kwargs):
        self.check_runs.append(kwargs)

    async def create_pr_comment(self, pr_number, body):
        self.comments.append((pr_number, body))


def _parsed(pr_number=7):
    return {
        "kind": "pull_request",
        "commit_sha": "abcdef1234567890",
        "pr_number": pr_number,
        "branch": "feat/x",
        "sender": "alice",
    }


def _results(status="block"):
    return [
        {
            "workflow_id": 1,
            "workflow_name": "Nightly",
            "status": "evaluated",
            "collected_snapshots": 0,
            "summary": {
                "status": status,
                "block_count": 1,
                "warn_count": 0,
                "info_count": 0,
                "pass_count": 2,
            },
            "findings": [
                {
                    "component": "torch",
                    "status": "violation",
                    "severity": "block",
                    "message": "torch 与 triton 不兼容",
                }
            ],
        }
    ]


class TestPublishResults:
    def test_block_maps_to_failure_and_comment_created(self):
        github = _FakeGithub()
        published = asyncio.run(publish_results(github, _parsed(), _results("block")))
        assert published == {"check_runs": 1, "comment": True}
        assert github.check_runs[0]["conclusion"] == "failure"
        assert github.comments[0][0] == 7

    def test_pass_maps_to_success(self):
        github = _FakeGithub()
        asyncio.run(publish_results(github, _parsed(), _results("pass")))
        assert github.check_runs[0]["conclusion"] == "success"

    def test_push_without_pr_skips_comment(self):
        github = _FakeGithub()
        published = asyncio.run(
            publish_results(github, _parsed(pr_number=None), _results("warn"))
        )
        assert published["comment"] is False
        assert github.comments == []
        assert github.check_runs[0]["conclusion"] == "neutral"

    def test_pending_result_skips_check_run(self):
        github = _FakeGithub()
        results = [{
            "workflow_id": 1,
            "workflow_name": "Nightly",
            "status": "pending_snapshot",
            "collected_snapshots": 0,
            "summary": None,
        }]
        asyncio.run(publish_results(github, _parsed(), results))
        assert github.check_runs == []

    def test_render_markdown_contains_status(self):
        text = render_summary_markdown(_parsed(), _results("block"))
        assert "发布件配套预检" in text
        assert "block 1" in text

    def test_render_markdown_lists_findings(self):
        text = render_summary_markdown(_parsed(), _results("block"))
        assert "torch" in text
        assert "torch 与 triton 不兼容" in text

    def test_gate_decision_overrides_summary(self):
        github = _FakeGithub()
        results = _results("block")
        results[0]["gate"] = {
            "decision": "warn",
            "mode": "warn",
            "reason": "门禁模式为 warn，仅告警",
            "blocked_findings": [],
            "downgraded_findings": [],
        }
        asyncio.run(publish_results(github, _parsed(), results))
        assert github.check_runs[0]["conclusion"] == "neutral"
        assert "门禁" in github.check_runs[0]["title"]
