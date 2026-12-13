"""Entrypoint sent to the isolated Python image. Communicate over stdin/stdout."""
import contextlib
import inspect
import json
import sys
import types

try:
    import requests
except ImportError:
    from pip._vendor import requests
    sys.modules["requests"] = requests

channel = sys.stdout


def exchange(message):
    print(json.dumps(message), file=channel, flush=True)
    reply = json.loads(sys.stdin.readline())
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return reply


class Context:
    def getUserData(self, key):
        if key == invocation["token_key"]:
            return exchange({"op": "credential"})["handle"]
        return None


    def dispatch_workflow(self, repository, workflow, *, ref, inputs):
        token = self.getUserData(invocation["token_key"])
        return requests.post(
            f"{invocation['github_api_url']}/repos/{repository}/actions/workflows/{workflow}/dispatches",
            headers={"Authorization": f"Bearer {token}"},
            json={"ref": ref, "inputs": inputs},
            timeout=30,
        )


class GitHubTransport(requests.adapters.BaseAdapter):
    def send(self, request, **kwargs):
        reply = exchange({
            "op": "request", "method": request.method, "url": request.url,
            "authorization": request.headers.get("Authorization"),
            "json": json.loads(request.body or "null"),
        })
        response = requests.Response()
        response.status_code = reply["status"]
        response._content = reply["body"].encode()
        response.url, response.request = request.url, request
        return response

    def close(self):
        pass


original_init = requests.Session.__init__


def init_session(self):
    original_init(self)
    self.mount(invocation["github_api_url"] + "/", GitHubTransport())


requests.Session.__init__ = init_session
invocation = json.loads(sys.stdin.readline())
namespace = {"__name__": "user_function"}
with contextlib.redirect_stdout(sys.stderr):
    exec(compile(invocation["source"], "function.py", "exec"), namespace)
    if isinstance(invocation["event"], dict):
        for key, val in invocation["event"].items():
            if (
                key in namespace
                and not key.startswith("_")
                and not callable(namespace[key])
                and not isinstance(namespace[key], types.ModuleType)
            ):
                namespace[key] = val
    handler = namespace.get("handler")
    if not callable(handler):
        raise ValueError("需要定义 handler(event, context)")
    try:
        inspect.signature(handler).bind(invocation["event"], Context())
    except TypeError:
        value = handler(invocation["event"])
    else:
        value = handler(invocation["event"], Context())
print(json.dumps({"op": "result", "value": value}, ensure_ascii=False, allow_nan=False), file=channel)
