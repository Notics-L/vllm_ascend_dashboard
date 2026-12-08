from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from infrastructure.core.github_credentials import GitHubCredential
from workflow_actions import function_github


@pytest.fixture
def broker(monkeypatch):
    db = AsyncMock()
    db.scalar.return_value = object()
    session = MagicMock()
    session.__aenter__.return_value = db
    monkeypatch.setattr(function_github, "SessionLocal", lambda: session)
    monkeypatch.setattr(function_github, "require_actions_permission", AsyncMock())
    credential = GitHubCredential("actions", "test-credential")
    monkeypatch.setattr(function_github, "get_github_credential", AsyncMock(return_value=credential))
    client = MagicMock()
    request = AsyncMock(return_value=httpx.Response(204))
    client.__aenter__.return_value.request = request
    monkeypatch.setattr(function_github, "GitHubAsyncClient", lambda **kwargs: client)
    dispatch = function_github.GitHubDispatch("operator")
    dispatch.repository = "vllm-project/vllm-ascend"
    return dispatch, request


@pytest.mark.asyncio
async def test_dispatch_uses_invocation_handle_and_passes_inputs(broker):
    dispatch, request = broker
    handle = (await dispatch({"op": "credential"}))["handle"]
    assert handle != "test-credential"
    path = "/repos/vllm-project/vllm-ascend/actions/workflows/test_a2.yaml/dispatches"
    payload = {"ref": "main", "inputs": {"drain_pr_runs": True}}
    response = await dispatch({"op": "request", "method": "POST", "url": "https://api.github.com" + path,
                               "authorization": "Bearer " + handle, "json": payload})
    assert response == {"status": 204, "body": ""}
    request.assert_awaited_once_with("POST", path, json={**payload, "return_run_details": True})


@pytest.mark.asyncio
@pytest.mark.parametrize("url", [
    "https://example.com",
    "https://api.github.com/repos/another/repo/actions/workflows/test_a2.yaml/dispatches",
])
async def test_other_destinations_are_rejected(broker, url):
    dispatch, request = broker
    with pytest.raises(ValueError):
        await dispatch({"op": "request", "method": "POST", "url": url,
                        "authorization": "Bearer " + dispatch.handle, "json": {}})
    request.assert_not_awaited()

@pytest.mark.asyncio
async def test_tracks_ids_from_each_dispatch_even_without_a_guest_return_value(broker):
    dispatch, request = broker
    request.side_effect = [httpx.Response(200, json={"workflow_run_id": 777}),
                           httpx.Response(200, json={"workflow_run_id": 888}), httpx.Response(403)]
    for workflow in ["a", "b", "c"]:
        url = f"https://api.github.com/repos/{dispatch.repository}/actions/workflows/{workflow}.yaml/dispatches"
        await dispatch({"op": "request", "method": "POST", "url": url,
                        "authorization": "Bearer " + dispatch.handle, "json": {"ref": "main"}})
    assert dispatch.runs == [
        {"repository": dispatch.repository, "workflow": "a.yaml", "run_id": "777"},
        {"repository": dispatch.repository, "workflow": "b.yaml", "run_id": "888"},
    ]
