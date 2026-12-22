#!/usr/bin/env bash
# Run from the repository root. App COPY instructions must not invalidate the base.
set -euo pipefail

key="$(
    {
        awk '
            { sub(/\r$/, "") }
            /^FROM [$][{]BACKEND_BASE[}] AS production$/ { found=1; exit }
            { print }
            END { if (!found) exit 1 }
        ' backend/api/Dockerfile || { echo 'Missing backend base boundary' >&2; exit 1; }
        sha256sum backend/api/Dockerfile.dockerignore backend/pyproject.toml backend/uv.lock backend/README.md
    } | sha256sum
)"
printf 'deps-%s\n' "${key%% *}"
