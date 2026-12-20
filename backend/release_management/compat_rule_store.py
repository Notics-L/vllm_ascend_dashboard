"""配套规则持久化服务（CRUD / 状态流转 / 冲突校验）。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseCompatRule
from release_management.compat_rule_import import build_preview, parse_import_file, row_to_payload
from release_management.compat_rule_service import (
    detect_rule_conflicts,
    normalize_rule_payload,
)

EDITABLE_FIELDS = (
    "rule_name",
    "repo_owner",
    "repo_name",
    "left_component",
    "left_constraint",
    "right_component",
    "right_constraint",
    "relation",
    "env_constraints",
    "severity",
    "status",
    "source",
    "source_ref",
    "confidence",
    "effective_from",
    "effective_to",
    "notes",
)


class CompatRuleStore:
    def __init__(self, db: AsyncSession):
        self.db = db

    @staticmethod
    def to_dict(rule: ReleaseCompatRule) -> dict[str, Any]:
        return {
            "id": rule.id,
            "rule_name": rule.rule_name,
            "repo_owner": rule.repo_owner,
            "repo_name": rule.repo_name,
            "left_component": rule.left_component,
            "left_constraint": rule.left_constraint,
            "right_component": rule.right_component,
            "right_constraint": rule.right_constraint,
            "relation": rule.relation,
            "env_constraints": rule.env_constraints or {},
            "severity": rule.severity,
            "status": rule.status,
            "source": rule.source,
            "source_ref": rule.source_ref,
            "confidence": float(rule.confidence) if rule.confidence is not None else 1.0,
            "effective_from": rule.effective_from.isoformat() if rule.effective_from else None,
            "effective_to": rule.effective_to.isoformat() if rule.effective_to else None,
            "notes": rule.notes,
            "created_by": rule.created_by,
            "updated_by": rule.updated_by,
            "created_at": rule.created_at.isoformat() if rule.created_at else None,
            "updated_at": rule.updated_at.isoformat() if rule.updated_at else None,
        }

    async def list_rules(
        self,
        *,
        status: str | None = None,
        relation: str | None = None,
        source: str | None = None,
        severity: str | None = None,
        component: str | None = None,
        keyword: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> dict[str, Any]:
        conditions = []
        if status:
            conditions.append(ReleaseCompatRule.status == status)
        if relation:
            conditions.append(ReleaseCompatRule.relation == relation)
        if source:
            conditions.append(ReleaseCompatRule.source == source)
        if severity:
            conditions.append(ReleaseCompatRule.severity == severity)
        if component:
            conditions.append(or_(
                ReleaseCompatRule.left_component == component,
                ReleaseCompatRule.right_component == component,
            ))
        if keyword:
            like = f"%{keyword.strip()}%"
            conditions.append(or_(
                ReleaseCompatRule.rule_name.like(like),
                ReleaseCompatRule.left_component.like(like),
                ReleaseCompatRule.right_component.like(like),
            ))

        base = select(ReleaseCompatRule)
        if conditions:
            base = base.where(*conditions)
        total = (await self.db.execute(
            select(func.count()).select_from(base.subquery())
        )).scalar_one()

        page = max(1, page)
        page_size = min(200, max(1, page_size))
        rows = (await self.db.execute(
            base.order_by(
                ReleaseCompatRule.updated_at.desc(),
                ReleaseCompatRule.id.desc(),
            )
            .offset((page - 1) * page_size)
            .limit(page_size)
        )).scalars().all()
        return {
            "items": [self.to_dict(row) for row in rows],
            "total": total,
            "page": page,
            "page_size": page_size,
        }

    async def get_rule(self, rule_id: int) -> ReleaseCompatRule | None:
        return await self.db.get(ReleaseCompatRule, rule_id)

    async def _existing_rules(
        self,
        left_component: str,
        right_component: str,
        exclude_id: int | None = None,
    ) -> list[ReleaseCompatRule]:
        stmt = select(ReleaseCompatRule).where(
            ReleaseCompatRule.status != "deprecated",
            ReleaseCompatRule.left_component == left_component,
            ReleaseCompatRule.right_component == right_component,
        )
        if exclude_id is not None:
            stmt = stmt.where(ReleaseCompatRule.id != exclude_id)
        return list((await self.db.execute(stmt)).scalars().all())

    async def _check_conflicts(
        self,
        payload: dict[str, Any],
        exclude_id: int | None = None,
    ) -> list[dict[str, Any]]:
        existing = await self._existing_rules(
            payload["left_component"],
            payload["right_component"],
            exclude_id=exclude_id,
        )
        return detect_rule_conflicts(payload, existing)

    async def _ensure_unique_name(self, name: str, exclude_id: int | None = None) -> None:
        stmt = select(ReleaseCompatRule.id).where(ReleaseCompatRule.rule_name == name)
        if exclude_id is not None:
            stmt = stmt.where(ReleaseCompatRule.id != exclude_id)
        existing = (await self.db.execute(stmt)).first()
        if existing:
            raise ValueError(f"规则名称已存在: {name}")

    @staticmethod
    def _apply(rule: ReleaseCompatRule, payload: dict[str, Any], username: str | None) -> None:
        for field in EDITABLE_FIELDS:
            if field in payload:
                setattr(rule, field, payload[field])
        rule.updated_by = username

    async def create_rule(
        self, data: dict[str, Any], username: str | None = None
    ) -> dict[str, Any]:
        payload = normalize_rule_payload(data)
        if payload["validation_errors"]:
            raise ValueError(";".join(payload["validation_errors"]))
        await self._ensure_unique_name(payload["rule_name"])
        conflicts = await self._check_conflicts(payload)
        if any(item["type"] == "duplicate" for item in conflicts):
            raise ValueError("已存在完全相同的规则")
        if conflicts:
            payload["status"] = "draft"

        rule = ReleaseCompatRule(
            rule_name=payload["rule_name"],
            repo_owner=payload.get("repo_owner"),
            repo_name=payload.get("repo_name"),
            left_component=payload["left_component"],
            left_constraint=payload["left_constraint"],
            right_component=payload["right_component"],
            right_constraint=payload["right_constraint"],
            relation=payload["relation"],
            env_constraints=payload["env_constraints"],
            severity=payload["severity"],
            status=payload["status"],
            source=payload["source"],
            source_ref=payload["source_ref"],
            confidence=payload["confidence"],
            effective_from=payload["effective_from"],
            effective_to=payload["effective_to"],
            notes=payload["notes"],
            created_by=username,
            updated_by=username,
        )
        self.db.add(rule)
        await self.db.commit()
        await self.db.refresh(rule)
        return {"rule": self.to_dict(rule), "conflicts": conflicts}

    async def update_rule(
        self,
        rule_id: int,
        data: dict[str, Any],
        username: str | None = None,
    ) -> dict[str, Any] | None:
        rule = await self.get_rule(rule_id)
        if not rule:
            return None
        merged = self.to_dict(rule)
        merged.update({key: value for key, value in data.items() if key in EDITABLE_FIELDS})
        payload = normalize_rule_payload(merged)
        if payload["validation_errors"]:
            raise ValueError(";".join(payload["validation_errors"]))
        await self._ensure_unique_name(payload["rule_name"], exclude_id=rule_id)
        conflicts = await self._check_conflicts(payload, exclude_id=rule_id)
        if any(item["type"] == "duplicate" for item in conflicts):
            raise ValueError("已存在完全相同的规则")
        if conflicts and payload["status"] == "active":
            payload["status"] = "draft"
            conflicts.append({
                "type": "activation_blocked",
                "message": "存在规则冲突，已自动降级为 draft",
            })

        self._apply(rule, payload, username)
        await self.db.commit()
        await self.db.refresh(rule)
        return {"rule": self.to_dict(rule), "conflicts": conflicts}

    async def set_status(
        self,
        rule_id: int,
        status: str,
        username: str | None = None,
    ) -> dict[str, Any] | None:
        rule = await self.get_rule(rule_id)
        if not rule:
            return None
        if status == "active":
            payload = normalize_rule_payload(self.to_dict(rule))
            if payload["validation_errors"]:
                raise ValueError(";".join(payload["validation_errors"]))
            conflicts = await self._check_conflicts(payload, exclude_id=rule_id)
            if conflicts:
                raise ValueError(
                    "规则存在冲突，无法激活: "
                    + "; ".join(item["message"] for item in conflicts)
                )
        rule.status = status
        rule.updated_by = username
        await self.db.commit()
        await self.db.refresh(rule)
        return self.to_dict(rule)

    async def summary(self) -> dict[str, Any]:
        rows = (await self.db.execute(select(ReleaseCompatRule))).scalars().all()
        by_status: dict[str, int] = {}
        by_source: dict[str, int] = {}
        by_severity: dict[str, int] = {}
        for rule in rows:
            by_status[rule.status] = by_status.get(rule.status, 0) + 1
            by_source[rule.source] = by_source.get(rule.source, 0) + 1
            by_severity[rule.severity] = by_severity.get(rule.severity, 0) + 1
        return {
            "total": len(rows),
            "by_status": by_status,
            "by_source": by_source,
            "by_severity": by_severity,
        }
    async def _all_rules(self) -> list[ReleaseCompatRule]:
        return list((await self.db.execute(select(ReleaseCompatRule))).scalars().all())

    async def preview_import(self, content: bytes, filename: str) -> dict[str, Any]:
        rows = parse_import_file(content, filename)
        existing = await self._all_rules()
        existing_by_name = {rule.rule_name: rule for rule in existing}
        return build_preview(rows, existing_by_name, existing)

    async def commit_import(
        self,
        rows: list[dict[str, Any]],
        default_action: str = "merge",
        username: str | None = None,
    ) -> dict[str, Any]:
        counts = {
            "created": 0,
            "updated": 0,
            "merged": 0,
            "skipped": 0,
            "failed": 0,
        }
        errors: list[dict[str, Any]] = []
        for row in rows:
            row_no = row.get("row")
            if row.get("errors"):
                counts["skipped"] += 1
                errors.append({"row": row_no, "errors": row["errors"]})
                continue
            action = str(row.get("action") or default_action)
            payload = row_to_payload(row)
            if row.get("env_constraints") and not payload.get("env_constraints"):
                payload["env_constraints"] = row["env_constraints"]

            rule_name = str(payload.get("rule_name") or row.get("rule_name") or "").strip()
            existing = (
                await self.db.execute(
                    select(ReleaseCompatRule).where(
                        ReleaseCompatRule.rule_name == rule_name
                    )
                )
            ).scalar_one_or_none()

            try:
                if existing:
                    if action == "skip":
                        counts["skipped"] += 1
                        continue
                    if action == "merge":
                        merged = self.to_dict(existing)
                        env = dict(merged.get("env_constraints") or {})
                        env.update(payload.get("env_constraints") or {})
                        merged.update({
                            key: value for key, value in payload.items()
                            if value not in (None, "", [], {})
                        })
                        merged["env_constraints"] = env
                        await self.update_rule(existing.id, merged, username)
                        counts["merged"] += 1
                    else:
                        await self.update_rule(existing.id, payload, username)
                        counts["updated"] += 1
                else:
                    if action == "skip":
                        counts["skipped"] += 1
                        continue
                    await self.create_rule(payload, username)
                    counts["created"] += 1
            except ValueError as exc:
                counts["failed"] += 1
                errors.append({"row": row_no, "rule_name": rule_name, "errors": [str(exc)]})

        return {**counts, "errors": errors}

