# Operations

Operational commands are separated from deployment declarations.

- `production/`: deployment, backup, restore verification, migration, and health checks.
- `cluster/`: node membership, replica promotion, and failover tooling.
- `development/`: local-only setup and diagnostics.

### Actions Python functions

To deploy scheduled or manual Python functions, configure a dedicated rootless
Docker daemon running as a nonprivileged account with delegated cgroup v2 memory,
CPU and PID limits. Never point the runner at the Docker daemon that owns the
dashboard's containers and data volumes. The guest image must be available in
the rootless daemon without a registry pull at runtime.

Set these variables in the external production environment file:

- `DASHBOARD_ACTIONS_FUNCTIONS_ENABLED=true`
- `ACTIONS_SANDBOX_DOCKER_SOCKET`: absolute path to the dedicated rootless socket.
- `ACTIONS_SANDBOX_DOCKER_CLI`: absolute path to a compatible Linux Docker CLI
  executable (a static binary is portable across host and container).
- `ACTIONS_FUNCTION_RUNNER_UID` and `ACTIONS_FUNCTION_RUNNER_GID`: an
  unprivileged numeric identity allowed to access that socket.
- `ACTIONS_FUNCTION_RUNNER_JWT_SECRET`: a separate random value of at least 32
  characters for shared settings validation. Do not reuse the web signing key.
- `ACTIONS_PYTHON_IMAGE`: digest-pinned Python 3.12 guest image already loaded
  into the isolated daemon.

Check existing queued runs and enabled overdue schedules before enabling this
role: the worker processes the existing queue and catches up each overdue
schedule once. The deploy script exercises the sandbox with an in-memory
function that cannot dispatch to GitHub before stopping production writers.
After deployment verify that an approved no-op Cron function appears in the
trigger history and reaches `succeeded`; the container health check monitors both
the Cron and queue loops. Keep the API, scheduling and execution paths separate.

Run production deployment only through `production/deploy.sh`. It reads
`deploy/compose/production/compose.yml` and the runtime environment file
selected by `DASHBOARD_ENV_FILE` (default:
`/etc/vllm-ascend-dashboard/production.env`). In production, that environment file and
the LiteLLM/MySQL config files must live outside the Git checkout; the paths
are supplied through `DASHBOARD_RUNTIME_ENV_FILE`,
`DASHBOARD_LITELLM_CONFIG_FILE`, and `DASHBOARD_MYSQL_CONFIG_FILE`.

Install the daily 02:00 core backup once with `bash operations/production/install-backup-cron.sh --daily`.
The two newest verified snapshots per server/database set are retained across
core and full profiles. Old untyped archives are not rotated automatically.
Deployments only check existing backups and never start a dump or test restore.
The default `deploy.sh` compares the target with the last healthy release,
including when using `--no-pull`. All deployments, including migrations and
`deploy.sh --full`, prefer the scheduled core snapshot and fall back to a
verified full snapshot. Assess destructive changes separately: only full
backups support whole-database recovery. See
[the upgrade guide](../docs/current/production-upgrade-guide.md) for recovery limits.

The database volume names are explicit and external. The deployment refuses
to create a missing volume, because doing so could start the service against
an empty database. A one-time configuration migration should be performed
from a protected temporary location on the target host, verified, and then
removed; it must not become an application or repository configuration file.

For the existing installation, the one-time preparation is equivalent to:

```bash
install -d -m 700 /etc/vllm-ascend-dashboard
install -m 600 /opt/vllm_ascend_dashboard/.env.production \
  /etc/vllm-ascend-dashboard/production.env
install -m 600 /opt/vllm_ascend_dashboard/deploy/config/litellm_config.yaml \
  /etc/vllm-ascend-dashboard/litellm_config.yaml
install -m 644 /opt/vllm_ascend_dashboard/deploy/config/mysql.cnf \
  /etc/vllm-ascend-dashboard/mysql.cnf
```

The copied environment file must then be updated with the immutable image
digests and the external paths from `.env.production.example`. The database
is migrated in place through the existing external MySQL volume; no database
dump is copied into the Git checkout. Any temporary conversion script or
plaintext export is deleted after its checksum, row counts, and service
health have been verified.
