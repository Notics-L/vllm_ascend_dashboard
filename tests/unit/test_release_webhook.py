"""Unit tests for GitHub webhook parsing and signature verification."""
import hmac
from hashlib import sha256

from release_management.webhook_service import (
    extract_webhook_event,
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
