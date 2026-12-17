"""首批配套规则示例（draft，需人工评审后激活）。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseCompatRule

SEED_RULES: list[dict[str, Any]] = [
    {
        "rule_name": "seed-torch-triton-tested-with",
        "left_component": "torch",
        "left_constraint": "==2.13.0",
        "right_component": "triton",
        "right_constraint": ">=3.2,<3.3",
        "relation": "tested_with",
        "severity": "warn",
        "env_constraints": {"python": ">=3.10,<3.12", "arch": ["aarch64", "x86_64"]},
        "notes": "示例规则：torch 与 triton 已验证组合，需按实际上游矩阵评审后激活",
    },
    {
        "rule_name": "seed-torch-npu-cann-requires",
        "left_component": "torch-npu",
        "left_constraint": "==2.13.0",
        "right_component": "CANN",
        "right_constraint": "==8.1.RC1",
        "relation": "requires",
        "severity": "warn",
        "env_constraints": {"device": ["npu"], "python": ">=3.10,<3.12"},
        "notes": "示例规则：torch-npu 与 CANN 配套要求，需确认具体小版本",
    },
    {
        "rule_name": "seed-vllm-ascend-vllm-tested-with",
        "left_component": "vllm-ascend",
        "left_constraint": "==0.11.0",
        "right_component": "vllm",
        "right_constraint": "==0.11.0",
        "relation": "tested_with",
        "severity": "warn",
        "env_constraints": {"device": ["npu"]},
        "notes": "示例规则：vllm-ascend 与 vllm 版本组合，需按发布说明评审",
    },
    {
        "rule_name": "seed-vllm-ascend-torch-npu-tested-with",
        "left_component": "vllm-ascend",
        "left_constraint": "==0.11.0",
        "right_component": "torch-npu",
        "right_constraint": "==2.13.0",
        "relation": "tested_with",
        "severity": "warn",
        "env_constraints": {"device": ["npu"], "python": ">=3.10,<3.12"},
        "notes": "示例规则：vllm-ascend 与 torch-npu 版本组合，需按发布说明评审",
    },
    {
        "rule_name": "seed-vllm-ascend-python-requires",
        "left_component": "vllm-ascend",
        "left_constraint": "==0.11.0",
        "right_component": "Python",
        "right_constraint": ">=3.10,<3.12",
        "relation": "requires",
        "severity": "info",
        "env_constraints": {},
        "notes": "示例规则：vllm-ascend 的 Python 版本范围，需按发布说明评审",
    },
]


async def seed_compat_rules(db: AsyncSession) -> dict[str, int]:
    """幂等插入示例规则；已存在的规则名不覆盖用户修改。"""
    existing_names = set((await db.execute(
        select(ReleaseCompatRule.rule_name)
    )).scalars().all())

    created = 0
    for data in SEED_RULES:
        if data["rule_name"] in existing_names:
            continue
        db.add(ReleaseCompatRule(
            rule_name=data["rule_name"],
            left_component=data["left_component"],
            left_constraint=data["left_constraint"],
            right_component=data["right_component"],
            right_constraint=data["right_constraint"],
            relation=data["relation"],
            env_constraints=data.get("env_constraints") or {},
            severity=data.get("severity", "warn"),
            status="draft",
            source="manual",
            source_ref=None,
            confidence=0.8,
            notes=data.get("notes"),
            created_by="seed",
            updated_by="seed",
        ))
        created += 1

    if created:
        await db.commit()
    return {"created": created, "skipped": len(SEED_RULES) - created}
