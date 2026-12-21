#!/usr/bin/env bash
# Called before replacing checkout files. Use the last healthy deployment,
# not HEAD: a previous pull or a failed deployment may have advanced HEAD.
choose_release_mode() {
    local baseline="$1" target="$2" changes
    if [[ ! "$baseline" =~ ^[0-9a-f]{40}$ ]] ||
        ! git -C "$PROJECT_ROOT" merge-base --is-ancestor "$baseline" "$target"; then
        echo full
        return
    fi
    changes="$(git -C "$PROJECT_ROOT" diff --name-only --no-renames "$baseline" "$target" -- \
        database/ backend/infrastructure/persistence/ operations/production/migrate.sh \
        deploy/config-templates/mysql.cnf ':!database/seed_local_demo.py')" || return 1
    if [[ -n "$changes" ]]; then
        echo full
    else
        echo fast
    fi
}
