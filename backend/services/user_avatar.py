"""用户头像服务（支持自定义上传头像优先 + GitHub 头像本地缓存）

优先级规则（自己修改头像后，以自己修改的头像为主）：
1. 数据库 `user_avatars.custom_image_data` 存在 -> avatar_source="custom"
2. 数据库 `user_avatars.github_image_data` 存在 -> avatar_source="github"
3. `user_oauth_accounts.avatar_url` 存在 -> avatar_source="github"（外链兜底）
4. 以上均不存在 -> avatar_source=None, avatar_url=None
"""
from __future__ import annotations

import ipaddress
import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from infrastructure.persistence.models import UserAvatar

logger = logging.getLogger(__name__)

AvatarSource = Literal["custom", "github"]

MAX_AVATAR_BYTES = 2 * 1024 * 1024  # 2 MB
GITHUB_AVATAR_FETCH_TIMEOUT = httpx.Timeout(5.0, connect=3.0)
_MAX_GITHUB_AVATAR_REDIRECTS = 3

_EXACT_ALLOWED_GITHUB_AVATAR_HOSTS = frozenset(
    {
        "avatars.githubusercontent.com",
        "github.com",
        "identicons.github.com",
    }
)
_NUMBERED_GITHUB_AVATAR_HOST_RE = re.compile(r"^avatars\d+\.githubusercontent\.com$")


@dataclass(slots=True)
class AvatarMetadata:
    """Lightweight avatar metadata loaded without touching BLOB columns."""

    user_id: int
    has_custom: bool = False
    custom_updated_at: datetime | None = None
    has_github: bool = False
    github_updated_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(slots=True)
class ResolvedAvatar:
    """Resolved avatar URL and source exposed by auth/user API responses."""

    avatar_url: str | None = None
    avatar_source: AvatarSource | None = None


def detect_avatar_mime(raw: bytes) -> str | None:
    """Sniff binary magic bytes; strictly allow PNG, JPEG, GIF, and WebP (never SVG)."""
    if len(raw) >= 8 and raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(raw) >= 3 and raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(raw) >= 6 and raw[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return None


def validate_avatar_bytes(raw: bytes) -> str:
    """Validate uploaded avatar bytes for non-emptiness, size <= 2 MB, and safe image magic bytes."""
    if not raw:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="上传的头像文件为空",
        )
    if len(raw) > MAX_AVATAR_BYTES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="头像图片大小不能超过 2 MB",
        )
    mime = detect_avatar_mime(raw)
    if mime is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="仅支持 PNG、JPG、GIF、WebP 格式的图片",
        )
    return mime


def _to_unix_ts(dt: datetime | None) -> int:
    if dt is None:
        return 0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return max(0, int(dt.timestamp()))


def _row_high_water_utc(row: UserAvatar | None) -> datetime | None:
    """Return the highest timestamp across all avatar columns on `row`."""
    if row is None:
        return None
    candidates = [
        ts
        for ts in (row.custom_updated_at, row.github_updated_at, row.updated_at)
        if ts is not None
    ]
    if not candidates:
        return None
    return max(candidates, key=_to_unix_ts)


def _next_monotonic_utc(previous: datetime | None) -> datetime:
    """Return current UTC timestamp strictly newer (in whole seconds) than `previous` for cache busting."""
    now = datetime.now(UTC)
    prev_ts = _to_unix_ts(previous)
    if prev_ts > 0 and _to_unix_ts(now) <= prev_ts:
        return datetime.fromtimestamp(prev_ts + 1, UTC)
    return now


def is_allowed_github_avatar_url(url: str | None) -> bool:
    """Strictly enforce HTTPS and GitHub avatar host allowlist to prevent SSRF."""
    if not url or not isinstance(url, str):
        return False
    cleaned = url.strip()
    if not cleaned or "\\" in cleaned:
        return False
    try:
        parsed = urlparse(cleaned)
        port = parsed.port
    except ValueError:
        return False

    if parsed.scheme.lower() != "https":
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    if port not in (None, 443):
        return False

    host = (parsed.hostname or "").rstrip(".").lower()
    if not host:
        return False
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        pass

    return host in _EXACT_ALLOWED_GITHUB_AVATAR_HOSTS or bool(
        _NUMBERED_GITHUB_AVATAR_HOST_RE.fullmatch(host)
    )


def resolve_user_avatar(
    user_id: int,
    meta: AvatarMetadata | None,
    github_avatar_url: str | None = None,
) -> ResolvedAvatar:
    """Resolve effective avatar URL and source with custom avatar taking strict priority."""
    if meta is not None and meta.has_custom:
        ts = _to_unix_ts(meta.custom_updated_at or meta.updated_at)
        return ResolvedAvatar(
            avatar_url=f"/api/v1/auth/avatars/{user_id}?v={ts}",
            avatar_source="custom",
        )
    if meta is not None and meta.has_github:
        ts = _to_unix_ts(meta.github_updated_at or meta.updated_at)
        return ResolvedAvatar(
            avatar_url=f"/api/v1/auth/avatars/{user_id}?v={ts}",
            avatar_source="github",
        )
    cleaned_gh = (github_avatar_url or "").strip()
    if cleaned_gh:
        return ResolvedAvatar(
            avatar_url=cleaned_gh,
            avatar_source="github",
        )
    return ResolvedAvatar(avatar_url=None, avatar_source=None)


def _meta_from_row(row: UserAvatar) -> AvatarMetadata:
    return AvatarMetadata(
        user_id=int(row.user_id),
        has_custom=bool(row.custom_content_type)
        and (row.custom_size_bytes is None or int(row.custom_size_bytes) > 0),
        custom_updated_at=row.custom_updated_at,
        has_github=bool(row.github_content_type)
        and (row.github_size_bytes is None or int(row.github_size_bytes) > 0),
        github_updated_at=row.github_updated_at,
        updated_at=row.updated_at,
    )


async def load_user_avatar_map(
    db: AsyncSession,
    user_ids: Sequence[int],
) -> dict[int, AvatarMetadata]:
    """Batch-load lightweight avatar metadata for users WITHOUT selecting BLOB columns."""
    unique_ids = sorted({int(uid) for uid in user_ids if uid is not None})
    if not unique_ids:
        return {}

    stmt = select(
        UserAvatar.user_id,
        UserAvatar.custom_content_type,
        UserAvatar.custom_size_bytes,
        UserAvatar.custom_updated_at,
        UserAvatar.github_content_type,
        UserAvatar.github_size_bytes,
        UserAvatar.github_updated_at,
        UserAvatar.updated_at,
    ).where(UserAvatar.user_id.in_(unique_ids))
    rows = (await db.execute(stmt)).all()
    result: dict[int, AvatarMetadata] = {}
    for row in rows:
        uid = int(row.user_id)
        result[uid] = AvatarMetadata(
            user_id=uid,
            has_custom=bool(row.custom_content_type)
            and (row.custom_size_bytes is None or int(row.custom_size_bytes) > 0),
            custom_updated_at=row.custom_updated_at,
            has_github=bool(row.github_content_type)
            and (row.github_size_bytes is None or int(row.github_size_bytes) > 0),
            github_updated_at=row.github_updated_at,
            updated_at=row.updated_at,
        )
    return result


async def safe_load_user_avatar_map(
    db: AsyncSession,
    user_ids: Sequence[int],
) -> dict[int, AvatarMetadata]:
    """Best-effort metadata batch lookup (tolerates environments before migration)."""
    try:
        return await load_user_avatar_map(db, user_ids)
    except Exception as exc:
        logger.debug("Skipped user avatar metadata lookup: %s", exc)
        return {}


async def load_user_avatar_meta(db: AsyncSession, user_id: int) -> AvatarMetadata | None:
    """Load lightweight avatar metadata for a single user without reading BLOB bytes."""
    return (await load_user_avatar_map(db, [user_id])).get(int(user_id))


async def safe_load_user_avatar_meta(db: AsyncSession, user_id: int) -> AvatarMetadata | None:
    """Best-effort single-user avatar metadata lookup."""
    return (await safe_load_user_avatar_map(db, [user_id])).get(int(user_id))


async def fetch_github_avatar_bytes(avatar_url: str | None) -> tuple[bytes, str] | None:
    """Best-effort fetch of a GitHub avatar with strict SSRF host validation, <=2MB cap, and magic-byte check."""
    if not is_allowed_github_avatar_url(avatar_url):
        if avatar_url and str(avatar_url).strip():
            parsed = urlparse(str(avatar_url).strip())
            logger.warning(
                "Rejected disallowed GitHub avatar URL (scheme=%s host=%s)",
                parsed.scheme,
                parsed.hostname,
            )
        return None

    current_url = str(avatar_url).strip()
    headers = {
        "User-Agent": "vllm-ascend-dashboard",
        "Accept": "image/png,image/jpeg,image/gif,image/webp,image/*;q=0.8",
    }
    try:
        async with httpx.AsyncClient(
            timeout=GITHUB_AVATAR_FETCH_TIMEOUT,
            verify=True,
            follow_redirects=False,
        ) as client:
            for _ in range(_MAX_GITHUB_AVATAR_REDIRECTS + 1):
                if not is_allowed_github_avatar_url(current_url):
                    logger.warning("Blocked GitHub avatar redirect to disallowed host")
                    return None
                async with client.stream("GET", current_url, headers=headers) as response:
                    if response.status_code in {301, 302, 303, 307, 308}:
                        location = response.headers.get("location")
                        if not location:
                            return None
                        current_url = urljoin(current_url, location.strip())
                        continue
                    if response.status_code != 200:
                        logger.warning(
                            "GitHub avatar fetch returned HTTP %s", response.status_code
                        )
                        return None

                    content_length = response.headers.get("content-length")
                    if content_length is not None:
                        try:
                            if int(content_length) > MAX_AVATAR_BYTES:
                                logger.warning("GitHub avatar exceeded 2 MB Content-Length limit")
                                return None
                        except ValueError:
                            pass

                    chunks: list[bytes] = []
                    total = 0
                    async for chunk in response.aiter_bytes():
                        total += len(chunk)
                        if total > MAX_AVATAR_BYTES:
                            logger.warning("GitHub avatar stream exceeded 2 MB limit")
                            return None
                        chunks.append(chunk)
                    raw = b"".join(chunks)
                    if not raw:
                        return None
                    mime = detect_avatar_mime(raw)
                    if mime is None:
                        logger.warning("GitHub avatar payload failed image magic-byte check")
                        return None
                    return raw, mime
            logger.warning("GitHub avatar fetch exceeded maximum redirect count")
            return None
    except (httpx.HTTPError, OSError, ValueError) as exc:
        logger.warning("Failed to fetch GitHub avatar (non-fatal): %s", type(exc).__name__)
        return None


async def cache_github_avatar(
    db: AsyncSession,
    user_id: int,
    avatar_url: str | None,
) -> AvatarMetadata | None:
    """Fetch and cache a user's GitHub avatar in MySQL.

    Callers should invoke this outside an open DB transaction so external HTTP
    latency never holds a DB pool connection. Updates ONLY `github_*` columns
    and NEVER overwrites `custom_*` columns. Swallows network/DB errors so
    OAuth login and account binding never fail if GitHub CDN is unreachable.
    """
    fetched = await fetch_github_avatar_bytes(avatar_url)
    if fetched is None:
        return None
    raw, mime = fetched

    async def _upsert() -> AvatarMetadata:
        row = (
            await db.execute(
                select(UserAvatar)
                .options(
                    defer(UserAvatar.custom_image_data),
                    defer(UserAvatar.github_image_data),
                )
                .where(UserAvatar.user_id == user_id)
            )
        ).scalar_one_or_none()
        now = _next_monotonic_utc(_row_high_water_utc(row))
        if row is None:
            row = UserAvatar(
                user_id=user_id,
                github_content_type=mime,
                github_size_bytes=len(raw),
                github_image_data=raw,
                github_updated_at=now,
                updated_at=now,
            )
            db.add(row)
        else:
            row.github_content_type = mime
            row.github_size_bytes = len(raw)
            row.github_image_data = raw
            row.github_updated_at = now
            row.updated_at = now
        await db.commit()
        return _meta_from_row(row)

    try:
        return await _upsert()
    except IntegrityError:
        await db.rollback()
        try:
            return await _upsert()
        except Exception as retry_exc:
            await db.rollback()
            logger.warning(
                "Failed to persist GitHub avatar after race for user %s: %s",
                user_id,
                retry_exc,
            )
            return None
    except Exception as exc:
        await db.rollback()
        logger.warning("Failed to persist GitHub avatar for user %s: %s", user_id, exc)
        return None


async def set_custom_avatar(
    db: AsyncSession,
    user_id: int,
    raw: bytes,
) -> AvatarMetadata:
    """Validate and store a custom uploaded avatar for `user_id` without touching `github_*` columns."""
    mime = validate_avatar_bytes(raw)

    async def _upsert() -> AvatarMetadata:
        row = (
            await db.execute(
                select(UserAvatar)
                .options(
                    defer(UserAvatar.custom_image_data),
                    defer(UserAvatar.github_image_data),
                )
                .where(UserAvatar.user_id == user_id)
            )
        ).scalar_one_or_none()
        now = _next_monotonic_utc(_row_high_water_utc(row))
        if row is None:
            row = UserAvatar(
                user_id=user_id,
                custom_content_type=mime,
                custom_size_bytes=len(raw),
                custom_image_data=raw,
                custom_updated_at=now,
                updated_at=now,
            )
            db.add(row)
        else:
            row.custom_content_type = mime
            row.custom_size_bytes = len(raw)
            row.custom_image_data = raw
            row.custom_updated_at = now
            row.updated_at = now
        await db.commit()
        return _meta_from_row(row)

    try:
        return await _upsert()
    except IntegrityError:
        await db.rollback()
        return await _upsert()


async def clear_custom_avatar(
    db: AsyncSession,
    user_id: int,
) -> AvatarMetadata | None:
    """Clear only `custom_*` columns so the user falls back to their GitHub avatar if bound."""
    row = (
        await db.execute(
            select(UserAvatar)
            .options(
                defer(UserAvatar.custom_image_data),
                defer(UserAvatar.github_image_data),
            )
            .where(UserAvatar.user_id == user_id)
        )
    ).scalar_one_or_none()
    if row is None:
        return None

    now = _next_monotonic_utc(_row_high_water_utc(row))
    row.custom_content_type = None
    row.custom_size_bytes = None
    row.custom_image_data = None
    row.custom_updated_at = None
    row.updated_at = now
    await db.commit()
    return _meta_from_row(row)


async def clear_github_avatar(
    db: AsyncSession,
    user_id: int,
) -> None:
    """Best-effort clear of cached `github_*` columns on GitHub unbind (preserves `custom_*`)."""
    try:
        row = (
            await db.execute(
                select(UserAvatar)
                .options(
                    defer(UserAvatar.custom_image_data),
                    defer(UserAvatar.github_image_data),
                )
                .where(UserAvatar.user_id == user_id)
            )
        ).scalar_one_or_none()
        if row is None:
            return
        row.github_content_type = None
        row.github_size_bytes = None
        row.github_image_data = None
        row.github_updated_at = None
        row.updated_at = _next_monotonic_utc(_row_high_water_utc(row))
        await db.commit()
    except Exception as exc:
        await db.rollback()
        logger.debug("Skipped clearing cached GitHub avatar for user %s: %s", user_id, exc)


async def load_resolved_avatar_bytes(
    db: AsyncSession,
    user_id: int,
) -> tuple[bytes, str, int] | None:
    """Load the active DB-stored avatar bytes for `user_id` (custom takes strict precedence over GitHub)."""
    meta = await load_user_avatar_meta(db, user_id)
    if meta is None:
        return None

    if meta.has_custom:
        row = (
            await db.execute(
                select(
                    UserAvatar.custom_image_data,
                    UserAvatar.custom_content_type,
                    UserAvatar.custom_updated_at,
                    UserAvatar.updated_at,
                ).where(UserAvatar.user_id == user_id)
            )
        ).one_or_none()
        if row is not None and row.custom_image_data and row.custom_content_type:
            ts = _to_unix_ts(row.custom_updated_at or row.updated_at)
            return bytes(row.custom_image_data), str(row.custom_content_type), ts

    if meta.has_github:
        row = (
            await db.execute(
                select(
                    UserAvatar.github_image_data,
                    UserAvatar.github_content_type,
                    UserAvatar.github_updated_at,
                    UserAvatar.updated_at,
                ).where(UserAvatar.user_id == user_id)
            )
        ).one_or_none()
        if row is not None and row.github_image_data and row.github_content_type:
            ts = _to_unix_ts(row.github_updated_at or row.updated_at)
            return bytes(row.github_image_data), str(row.github_content_type), ts

    return None
