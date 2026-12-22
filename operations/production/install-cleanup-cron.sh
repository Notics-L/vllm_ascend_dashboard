#!/usr/bin/env bash
# Run once when provisioning a host and when the cleanup policy changes.
set -euo pipefail
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${DASHBOARD_ENV_FILE:-/etc/vllm-ascend-dashboard/production.env}"
volume="${DASHBOARD_BACKEND_VOLUME:-vllm_ascend_dashboard_backend_data}"
[[ "$volume" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || { echo 'Invalid backend volume' >&2; exit 1; }
install -m 750 "$script_dir/cleanup-downloads.sh" /usr/local/sbin/dashboard-cleanup-downloads
tmp="$(mktemp /etc/cron.d/.dashboard-download-cleanup.XXXXXXXX)"
trap 'rm -f -- "$tmp"' EXIT
sed "s/^DASHBOARD_BACKEND_VOLUME=.*/DASHBOARD_BACKEND_VOLUME=$volume/" \
    "$script_dir/dashboard-download-cleanup.cron" > "$tmp"
chmod 644 "$tmp"
mv -f -- "$tmp" /etc/cron.d/dashboard-download-cleanup
echo 'Dashboard cleanup schedule installed'
