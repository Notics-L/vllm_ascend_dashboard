#!/usr/bin/env bash
# Sourced by deploy.sh. Keep image selection separate from migration decisions.
runtime_signature() {
    # Application image changes are handled separately, including a new
    # backend image for just one worker. Never persist the environment itself.
    {
        awk '!/^[[:space:]]*(export[[:space:]]+)?DASHBOARD_(FRONTEND|BACKEND|LITELLM)_IMAGE=/' "$ENV_FILE" || return 1
        if [[ -n "${bugfix_mount:-}" ]]; then printf 'bugfix-mount=%s\n' "$bugfix_mount"; fi
        if [[ -n "${DASHBOARD_MYSQL_CONFIG_FILE:-}" ]]; then
            sha256sum "$(runtime_file_path "$DASHBOARD_MYSQL_CONFIG_FILE")" || return 1
        fi
    } | sha256sum | awk '{print $1}'
}

proxy_signature() {
    {
        printf '%s\n' "${DASHBOARD_LITELLM_IMAGE:-}"
        if [[ -n "${DASHBOARD_LITELLM_CONFIG_FILE:-}" ]]; then
            sha256sum "$(runtime_file_path "$DASHBOARD_LITELLM_CONFIG_FILE")" || return 1
        fi
    } | sha256sum | awk '{print $1}'
}

select_services() {
    start_services=()
    pull_services=()
    if ! $FAST; then
        start_services=(mysql litellm frontend "${DATABASE_WRITERS[@]}")
        pull_services=(backend frontend litellm)
        return
    fi
    if $runtime; then shared=true frontend=true litellm=true; fi
    if $litellm; then
        start_services+=(litellm)
        pull_services+=(litellm)
    fi
    if $shared; then
        start_services+=("${DATABASE_WRITERS[@]}")
    else
        if $scheduler; then start_services+=(scheduler); fi
        if $collector; then start_services+=(collector); fi
    fi
    if $shared || $scheduler || $collector; then pull_services+=(backend); fi
    if $frontend; then
        start_services+=(frontend)
        pull_services+=(frontend)
    fi
}

selected() {
    [[ " ${start_services[*]} " == *" $1 "* ]]
}

# Keep one previous application plan, NOT a copy of any image or DB.
# The override permits different versions of services sharing a backend image.
save_rollback() {
    local service image
    {
        printf '%s %s %s\n' "$baseline" "$target" "$signature"
        for service in "${start_services[@]}"; do
            image="$(service_image "$service")" || return 1
            [[ "$image" =~ ^[a-zA-Z0-9./:@_-]+$ ]] || return 1
            printf '%s %s\n' "$service" "$image"
        done
    } > "$rollback_file.tmp" || return 1
    mv -- "$rollback_file.tmp" "$rollback_file"
}

load_rollback() {
    local released saved_signature service image extra
    [[ -s "$rollback_file" ]] || die "no compatible application rollback available"
    start_services=()
    rollback_yaml='services:'
    {
        read -r rollback_target released saved_signature || die "invalid rollback header"
        [[ "$rollback_target" =~ ^[0-9a-f]{40}$ && "$released" == "$1" &&
           "$signature" == "$saved_signature" ]] || die "checkout or runtime has changed since release"
        while read -r service image extra; do
            [[ " frontend ${DATABASE_WRITERS[*]} " == *" $service "* &&
               "$service" =~ ^[a-z-]+$ && "$image" =~ ^[a-zA-Z0-9./:@_-]+$ && -z "$extra" ]] ||
                die "invalid rollback service or image"
            start_services+=("$service")
            rollback_yaml+=$'\n'"  $service: {image: '$image'}"
        done
    } < "$rollback_file"
    (( ${#start_services[@]} )) || die "empty rollback"
}

restore_applications() {
    # Use only recorded overrides. Cron may already have removed a local tag.
    printf '%s\n' "$rollback_yaml" | compose -f - up -d --no-deps --pull missing "${start_services[@]}" ||
        return 1
    refresh_proxy || return 1
    wait_for_health
}

refresh_proxy() {
    if selected backend; then
        # The existing Nginx upstream resolves backend at configuration load.
        compose exec -T frontend nginx -s reload || return 1
    fi
}
