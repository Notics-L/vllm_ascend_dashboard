"""Loopback Git smart HTTP with a disposable CA and Basic authentication."""

import base64
import os
import secrets
import ssl
import subprocess
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


def publish_fixture(root):
    """Write only the synthetic feed to a temporary bare Git repository."""
    repo = root / "example/dashboard.git"
    stream = bytearray(b"commit refs/heads/data/example\ncommitter Fixture <git@example.invalid> 1 +0000\ndata 0\n\n")
    if not repo.exists():
        subprocess.run(["git", "init", "--bare", "--template=", str(repo)], check=True, capture_output=True)
    else:
        stream.extend(b"from refs/heads/data/example^0\n")
    for path in sorted((root / "feed").rglob("*")):
        if path.is_file():
            data = path.read_bytes()
            stream.extend(f"M 100644 inline {path.relative_to(root / 'feed')}\ndata {len(data)}\n".encode())
            stream.extend(data + b"\n")
    subprocess.run(["git", "fast-import", "--quiet"], cwd=repo, input=stream + b"\n", check=True, capture_output=True)


@contextmanager
def serve_git(root, monkeypatch):
    cert, key = root / "cert.pem", root / "key.pem"
    config = root / "openssl.cnf"
    config.write_text(
        "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\n"
    )
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
         "-subj", "/CN=localhost", "-config", str(config), "-keyout", str(key), "-out", str(cert)],
        check=True, capture_output=True,
    )
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    real_run = subprocess.run
    events = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            encoded = base64.b64encode(b"x-access-token:" + self.server.token).decode()
            auth = self.headers.get("Authorization", "")
            if not secrets.compare_digest(auth, "Basic " + encoded):
                if auth:
                    events.append("rejected")
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Basic realm="fixture"')
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            url = urlsplit(self.path)
            events.append(self.command)
            length = int(self.headers.get("Content-Length", "0"))
            response = real_run(
                ["git", "http-backend"],
                env={
                    "PATH": os.defpath, "GIT_PROJECT_ROOT": str(root / "example"),
                    "GIT_HTTP_EXPORT_ALL": "1", "REQUEST_METHOD": self.command,
                    "PATH_INFO": url.path.removeprefix("/example"), "QUERY_STRING": url.query,
                    "CONTENT_TYPE": self.headers.get("Content-Type", ""), "CONTENT_LENGTH": str(length),
                    "REMOTE_ADDR": "127.0.0.1", "GIT_CONFIG_NOSYSTEM": "1",
                },
                input=self.rfile.read(length), check=True, capture_output=True,
            )
            headers, body = response.stdout.split(b"\r\n\r\n", 1)
            self.send_response(200)
            for line in headers.decode().splitlines():
                name, value = line.split(":", 1)
                if name.lower() != "content-length":
                    self.send_header(name, value.strip())
            # GnuTLS must be able to finish the response before the TLS socket closes.
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_POST = do_GET

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def local_git(args, **kwargs):
            if "fetch" in args:
                remote = "https://github.com/example/dashboard.git"
                assert args[-2:] == [remote, "refs/heads/data/example"]
                assert "--no-recurse-submodules" in args and "http.followRedirects=false" in args
                env = kwargs["env"]
                assert env["GIT_ALLOW_PROTOCOL"] == "https" and env["GIT_TERMINAL_PROMPT"] == "0"
                assert not {"GIT_TRACE_CURL", "GITHUB_TOKEN", "GIT_SSH_COMMAND", "DATABASE_URL"} & env.keys()
                token = Path(env["BUGFIX_TOKEN_FILE"]).read_bytes().strip()
                encoded = base64.b64encode(b"x-access-token:" + token)
                exposed = repr((args, env)).encode()
                assert not any(s in exposed for s in (token, encoded))
                local = f"https://127.0.0.1:{server.server_port}/example/dashboard.git"
                args = [s.replace(remote, local) for s in args]
                env["GIT_SSL_CAINFO"] = str(cert)
            elif args[0] == "git":
                assert "BUGFIX_TOKEN_FILE" not in kwargs.get("env", {})
            return real_run(args, **kwargs)

        try:
            with monkeypatch.context() as patch:
                patch.setattr(subprocess, "run", local_git)
                yield server, events
        finally:
            server.shutdown()
            thread.join()
