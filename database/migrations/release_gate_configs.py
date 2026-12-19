"""Create release gate config and decision tables (P1-A)."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.models import ReleaseGateConfig, ReleaseGateDecision

logger = logging.getLogger("release_gate_migration")
MIGRATION_VERSION = "20261218_release_gate_configs"


async def _already_applied() -> bool:
    try:
        async with SessionLocal() as db:
            row = (await db.execute(
                text("SELECT 1 FROM migration_history WHERE version = :version LIMIT 1"),
                {"version": MIGRATION_VERSION},
            )).first()
            return row is not None
    except Exception:
        return False


async def _ensure_default_config() -> bool:
    async with SessionLocal() as db:
        row = (await db.execute(
            text(
                "SELECT id FROM release_gate_configs "
                "WHERE workflow_id IS NULL AND branch_pattern = '' LIMIT 1"
            )
        )).first()
        if row is not None:
            return False
        db.add(ReleaseGateConfig(
            workflow_id=None,
            branch_pattern="",
            mode="warn",
            min_confidence=0.8,
            exempt_labels=["compat-exempt"],
            notes="系统默认门禁配置：仅告警，不阻断",
            created_by="system",
            updated_by="system",
        ))
        await db.commit()
    return True


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync: ReleaseGateConfig.__table__.create(sync, checkfirst=True)
        )
        await conn.run_sync(
            lambda sync: ReleaseGateDecision.__table__.create(sync, checkfirst=True)
        )

    seeded = await _ensure_default_config()

    if await _already_applied():
        logger.info("Release gate migration already applied; skipping")
        return {"skipped": 1, "seeded": int(seeded)}

    async with SessionLocal() as db:
        await db.execute(
            text(
                "INSERT INTO migration_history (version) VALUES (:version) "
                "ON DUPLICATE KEY UPDATE version = VALUES(version)"
            ),
            {"version": MIGRATION_VERSION},
        )
        await db.commit()

    logger.info("Release gate tables created")
    return {"created": 2, "seeded": int(seeded)}
