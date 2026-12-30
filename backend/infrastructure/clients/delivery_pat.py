"""Read-only Git credential helper for a single private delivery fetch."""

import os
import re
import sys


def read(path: str) -> bytes:
    if not os.path.isabs(path) or not os.path.isfile(path):
        raise ValueError("Missing delivery token file")
    with open(path, "rb") as stream:
        raw = stream.read(513)
    return validate(raw)


def validate(raw: bytes) -> bytes:
    if len(raw) > 512 or not re.fullmatch(rb"github_pat_[A-Za-z0-9_]+(?:\r?\n)?", raw):
        raise ValueError("Invalid delivery token file")
    return raw.rstrip(b"\r\n")


if __name__ == "__main__" and sys.argv[1:] == ["get"]:
    # Git reads this pipe directly. Never persist credentials on store or erase.
    try:
        token = read(os.environ["BUGFIX_TOKEN_FILE"])
    except (KeyError, OSError, ValueError):
        sys.exit(1)
    sys.stdout.buffer.write(b"username=x-access-token\npassword=" + token + b"\n\n")
