# Default to a local build. CI supplies an already published dashboard-base image.
ARG BACKEND_BASE=dashboard-base
FROM ghcr.io/astral-sh/uv:0.11.28@sha256:0f36cb9361a3346885ca3677e3767016687b5a170c1a6b88465ec14aefec90aa AS uv
FROM docker.io/library/node:20-bookworm-slim AS node
FROM docker.io/library/python:3.11-slim@sha256:90744cff8f32887f075c47d747a173ff333e9e98801667af93c357fa9f5e28ff AS dependencies
WORKDIR /app
COPY --from=uv /uv /usr/local/bin/uv
COPY backend/pyproject.toml backend/uv.lock backend/README.md ./
ENV UV_PROJECT_ENVIRONMENT=/opt/venv
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project --link-mode=copy

FROM docker.io/library/python:3.11-slim@sha256:90744cff8f32887f075c47d747a173ff333e9e98801667af93c357fa9f5e28ff AS dashboard-base
WORKDIR /app

# Retain the default Debian and npm repositories on GitHub-hosted runners.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update \
    && apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        curl ca-certificates git openssh-client procps cloc libstdc++6 libatomic1 \
        libcairo2 libpango-1.0-0 libpangocairo-1.0-0 libgdk-pixbuf-2.0-0 libffi-dev shared-mime-info fonts-noto-cjk \
    && useradd --uid 1000 --create-home --shell /bin/bash appuser \
    && mkdir -p /app/data /app/logs \
    && install -d -o appuser -g appuser /home/appuser/.claude /home/appuser/.claude/skills

# Reuse official Node binaries instead of running another APT bootstrap.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN --mount=type=cache,target=/root/.npm \
    ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && npm install -g --no-fund --no-audit @anthropic-ai/claude-code jscpd \
    && command -v claude && command -v jscpd

COPY --from=dependencies /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# Keep application code below this boundary (see scripts/backend_base_tag.sh).
FROM ${BACKEND_BASE} AS production
WORKDIR /app
COPY backend/api/ ./api/
COPY backend/iam/ ./iam/
COPY backend/daily_pipeline/ ./daily_pipeline/
COPY backend/scheduler/ ./scheduler/
COPY backend/collector/ ./collector/
COPY backend/infrastructure/ ./infrastructure/
COPY backend/contracts/ ./contracts/
COPY backend/agent/ ./agent/
COPY backend/reporting/ ./reporting/
COPY backend/notifications/ ./notifications/
COPY backend/project_dashboard/ ./project_dashboard/
COPY backend/main2main_bugfix/ ./main2main_bugfix/
COPY backend/resource_dashboard/ ./resource_dashboard/
COPY backend/runner_monitoring/ ./runner_monitoring/
COPY backend/log_center/ ./log_center/
COPY backend/tooling/ ./tooling/
COPY backend/workflow_actions/ ./workflow_actions/

COPY backend/failure_analysis/ ./failure_analysis/
COPY backend/image_build/ ./image_build/
COPY backend/image_build_monitor/ ./image_build_monitor/
COPY backend/test_board/ ./test_board/
COPY backend/upstream_test/ ./upstream_test/
COPY backend/model_sync/ ./model_sync/
COPY backend/support_matrix/ ./support_matrix/
COPY backend/pr_pipeline/ ./pr_pipeline/
COPY backend/contributor_board/ ./contributor_board/
COPY backend/nightly_gantt/ ./nightly_gantt/
COPY backend/npu_queue/ ./npu_queue/
COPY backend/release_management/ ./release_management/
COPY backend/resources/ ./resources/
# The JSON file is an initial seed only. Runtime updates are persisted in the
# model_fo_mappings table, so keep the seed outside the mounted /app/data volume.
COPY data/model_fo_map.json ./resources/model_fo_map.json
COPY backend/templates/ ./templates/

# Copy skills/agents
COPY backend/.agents/ ./.agents/

COPY --link --chown=1000:1000 backend/.agents/skills/ /home/appuser/.claude/skills/

# Keep database bootstrap and migrations under their source-aligned package.
COPY database/ ./database/
COPY backend/services/ ./services/
COPY --link --chmod=755 backend/api/docker-entrypoint.sh /docker-entrypoint.sh

# Set environment variables
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    ENVIRONMENT=production \
    DEBUG=false \
    HOME=/home/appuser

# Don't switch to non-root user here - entrypoint script handles it
# USER appuser

# Expose port
EXPOSE 8000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD curl -f http://localhost:8000/health || exit 1

# Use entrypoint script to fix permissions and start application
# Note: ENTRYPOINT runs as root to fix volume permissions, then switches to appuser
ENTRYPOINT ["/docker-entrypoint.sh"]
