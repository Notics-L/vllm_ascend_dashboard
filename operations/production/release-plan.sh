#!/usr/bin/env bash
# Shared by push CI (before -> after) and deploy (last healthy -> target).
# The service flags describe code consumers, not distinct backend images.
plan_release() {
    local baseline="$1" target="$2" changes path
    plan=fast
    frontend=false backend=false scheduler=false collector=false shared=false
    litellm=false runtime=false
    if [[ ! "$baseline" =~ ^[0-9a-f]{40}$ ]] ||
        ! git -C "$PROJECT_ROOT" merge-base --is-ancestor "$baseline" "$target" 2>/dev/null; then
        plan=full
        frontend=true shared=true backend=true
        return 0
    fi
    # Do not let a rename out of an image or schema directory hide a deletion.
    changes="$(git -C "$PROJECT_ROOT" -c core.quotePath=false diff --name-only --no-renames "$baseline" "$target")" || return 1
    while IFS= read -r path; do
        case "$path" in
            ''|docs/*|tests/*|database/seed_local_demo.py) ;;
            frontend/*) frontend=true ;;
            database/*|backend/infrastructure/persistence/models/*|backend/workflow_actions/function_models.py|\
            operations/production/migrate.sh|deploy/config-templates/mysql.cnf)
                plan=full
                shared=true ;;
            backend/scheduler/leadership.py|backend/collector/ci.py|backend/collector/npu_job_facts.py|backend/collector/contributor_sync.py)
                # Imported by image_build, failure_analysis, npu_queue or contributor_board.
                shared=true ;;
            backend/scheduler/*) scheduler=true ;;
            backend/collector/*) collector=true ;;
            backend/*|data/*|.dockerignore|scripts/backend_base_tag.sh) shared=true ;;
            deploy/compose/production/litellm-entrypoint.sh) litellm=true ;;
            deploy/compose/production/*) runtime=true ;;
            .github/workflows/build-and-push.yml) shared=true frontend=true ;;
            operations/*|scripts/*|deploy/*|.github/*|*.md) ;;
            *) shared=true frontend=true ;;
        esac
    done <<< "$changes"
    if $shared || $scheduler || $collector; then backend=true; fi
}

choose_release_mode() {
    plan_release "$1" "$2" || return 1
    echo "$plan"
}
