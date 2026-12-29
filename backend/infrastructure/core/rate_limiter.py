import logging
import time
from collections import defaultdict

from infrastructure.core.config import settings

logger = logging.getLogger(__name__)

_rate_store: dict[str, list[float]] = defaultdict(list)
_PURGE_INTERVAL_SECONDS = 60.0
_last_purge_at: float = 0.0

RATE_LIMITS = {
    "register": {"max_requests": 30, "window_seconds": 3600},
    "login": {"max_requests": 30, "window_seconds": 300},
    "oauth_authorize": {"max_requests": 120, "window_seconds": 300},
    "oauth_callback": {"max_requests": 120, "window_seconds": 300},
}

_SETTINGS_MAX_OVERRIDE = {
    "register": "AUTH_RATE_LIMIT_REGISTER_MAX",
    "login": "AUTH_RATE_LIMIT_LOGIN_MAX",
    "oauth_authorize": "AUTH_RATE_LIMIT_OAUTH_MAX",
    "oauth_callback": "AUTH_RATE_LIMIT_OAUTH_MAX",
}


def _resolve_max_requests(action: str, default_max: int) -> int:
    attr = _SETTINGS_MAX_OVERRIDE.get(action)
    if not attr:
        return default_max
    raw = getattr(settings, attr, None)
    if isinstance(raw, int) and raw > 0:
        return raw
    return default_max


def check_rate_limit(ip_address: str, action: str) -> None:
    config = RATE_LIMITS.get(action)
    if not config:
        return
    key = f"{ip_address}:{action}"
    now = time.time()
    window = config["window_seconds"]
    max_req = _resolve_max_requests(action, config["max_requests"])
    global _last_purge_at
    if now - _last_purge_at >= _PURGE_INTERVAL_SECONDS:
        _purge_expired(now)
        _last_purge_at = now
    timestamps = _rate_store[key]
    timestamps[:] = [t for t in timestamps if now - t < window]
    if len(timestamps) >= max_req:
        raise ValueError(f"请求过于频繁，请在 {int(window / 60)} 分钟后重试")
    timestamps.append(now)


def _purge_expired(now: float) -> None:
    expired_keys = [k for k, ts in _rate_store.items() if not ts or now - ts[-1] > 86400]
    for k in expired_keys:
        del _rate_store[k]
