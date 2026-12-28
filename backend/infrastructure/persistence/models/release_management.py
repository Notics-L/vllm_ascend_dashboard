"""
发布件管理 - 数据库模型
"""
from datetime import UTC, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.types import JSON

from infrastructure.persistence.models import Base


class ReleaseWorkflow(Base):
    """发布件工作流配置表"""
    __tablename__ = "release_workflows"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    repo_owner = Column(String(100), nullable=False, index=True)
    repo_name = Column(String(100), nullable=False)
    workflow_id = Column(BigInteger, nullable=False)
    workflow_name = Column(String(255), nullable=False)
    workflow_path = Column(String(255), nullable=False)
    workflow_type = Column(String(50), default="image_build")
    enabled = Column(Boolean, default=True)
    last_sync_at = Column(DateTime)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))
    updated_at = Column(DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint("repo_owner", "repo_name", "workflow_path", name="uq_release_workflow"),
    )


class ReleaseBuildRun(Base):
    """构建运行记录表"""
    __tablename__ = "release_build_runs"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=False, index=True)
    github_run_id = Column(BigInteger, nullable=False)
    run_attempt = Column(Integer, default=1, nullable=False)
    status = Column(String(50), nullable=False, index=True)
    event = Column(String(50))
    display_title = Column(String(500))
    branch = Column(String(255))
    commit_sha = Column(String(40))
    created_at_remote = Column(DateTime, index=True)
    started_at_remote = Column(DateTime)
    completed_at_remote = Column(DateTime)
    wait_duration = Column(Float, default=0)
    exec_duration = Column(Float, default=0)
    wall_duration = Column(Float, default=0)
    image_size_bytes = Column(BigInteger)
    num_jobs = Column(Integer, default=0)
    conclusion_summary = Column(Text)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint("workflow_id", "github_run_id", name="uq_release_build_github_run"),
        Index("ix_release_build_workflow_status", "workflow_id", "status"),
    )


class ReleaseBuildGroup(Base):
    """Job 层级数据表"""
    __tablename__ = "release_build_groups"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=False, index=True)
    group_name = Column(String(255), nullable=False)
    target = Column(String(500))
    os_name = Column(String(500))
    phase = Column(String(50))
    status = Column(String(50))
    total_duration = Column(Float, default=0)
    runner_name = Column(String(255))
    architecture = Column(String(20))
    sub_job_name = Column(String(255))
    steps_json = Column(Text)

    __table_args__ = (
        Index("ix_release_build_group_target_phase", "target", "phase"),
    )


class ReleaseThirdPartyVersion(Base):
    """三方件版本记录表"""
    __tablename__ = "release_third_party_versions"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=False, index=True)
    component_name = Column(String(255), nullable=False, index=True)
    component_version = Column(String(100), nullable=False)
    component_category = Column(String(50))
    source_type = Column(String(50))
    source_line = Column(Text)
    source_file = Column(String(500))
    version_constraint = Column(String(255))
    repository_url = Column(String(500))
    detected_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint(
            "run_id",
            "component_name",
            "component_version",
            name="uq_release_tp_run_component_version",
        ),
        Index("ix_release_tp_component_version", "component_name", "component_version"),
    )


class ReleaseThirdPartyBaseline(Base):
    """第三方组件基线表"""
    __tablename__ = "release_third_party_baselines"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    component_name = Column(String(255), nullable=False, unique=True)
    component_category = Column(String(50))
    approved_versions = Column(Text)
    min_version = Column(String(100))
    max_version = Column(String(100))
    notes = Column(Text)
    is_active = Column(Boolean, default=True)
    updated_at = Column(DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC))


class ReleaseThirdPartyDependency(Base):
    """三方件依赖树节点表（P1 传递依赖）"""
    __tablename__ = "release_third_party_dependencies"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=False, index=True)
    name = Column(String(255), nullable=False, index=True)
    version = Column(String(100))
    version_constraint = Column(String(255))
    parent_name = Column(String(255))
    parent_path = Column(String(700))
    path = Column(String(700), nullable=False)
    depth = Column(Integer, default=0)
    is_root = Column(Boolean, default=False)
    status = Column(String(50), default="resolved")
    extras = Column(String(255))
    requires_python = Column(String(100))
    summary = Column(Text)
    source_type = Column(String(50), default="pypi")
    size_bytes = Column(BigInteger)
    download_count = Column(BigInteger)
    download_count_at = Column(DateTime)
    resolved_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint("run_id", "path", name="uq_release_tp_dependency_run_path"),
        Index("ix_release_tp_dependency_run_parent", "run_id", "parent_path"),
    )


class ReleaseDependencyEdge(Base):
    """commit 快照级别的依赖约束边（来自 lockfile 的父子约束）。"""
    __tablename__ = "release_dependency_edges"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    snapshot_id = Column(
        BigInteger,
        ForeignKey("release_snapshots.id"),
        nullable=False,
        index=True,
    )
    parent_name = Column(String(255), nullable=False)
    parent_version = Column(String(100))
    child_name = Column(String(255), nullable=False)
    child_specifier = Column(String(255))
    marker = Column(String(500))
    source_type = Column(String(50), default="lockfile")
    source_file = Column(String(500))
    confidence = Column(Float, default=1.0)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        Index("ix_release_dep_edge_snapshot_child", "snapshot_id", "child_name"),
    )


class ReleaseDependencyFallback(Base):
    """无 lockfile 时按 PyPI metadata 推断的依赖图缓存。"""
    __tablename__ = "release_dependency_fallbacks"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    snapshot_id = Column(
        BigInteger,
        ForeignKey("release_snapshots.id"),
        nullable=False,
        unique=True,
        index=True,
    )
    snapshot_hash = Column(String(64))
    resolved_versions = Column(JSON)
    edges = Column(JSON)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
    )


class ReleasePackageDownloadHistory(Base):
    """三方包下载量日级历史（用于月度/年度趋势）。"""
    __tablename__ = "release_package_download_history"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    package_name = Column(String(255), nullable=False, index=True)
    stat_date = Column(Date, nullable=False, index=True)
    downloads = Column(BigInteger, nullable=False, default=0)
    collected_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint(
            "package_name", "stat_date",
            name="uq_release_pkg_download_history",
        ),
    )


class ReleaseAIEvaluation(Base):
    """AI 评估报告表"""
    __tablename__ = "release_ai_evaluations"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=False, index=True)
    evaluation_type = Column(String(50))
    period_start = Column(Date)
    period_end = Column(Date)
    run_count = Column(Integer, default=0)
    trust_score = Column(Float)
    trust_level = Column(String(20))
    production_ready = Column(Boolean, default=False)
    llm_model = Column(String(100))
    executive_summary = Column(Text)
    findings = Column(Text)
    recommendations = Column(Text)
    risk_factors = Column(Text)
    data_quality_issues = Column(Text)
    report_content = Column(Text)
    generated_by = Column(String(255))
    generated_at = Column(DateTime, default=lambda: datetime.now(UTC), index=True)


class ReleaseAnalysisTask(Base):
    """分析任务调度表"""
    __tablename__ = "release_analysis_tasks"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=False, index=True)
    task_type = Column(String(50))
    trigger_source = Column(String(50), default="manual")
    status = Column(String(50), default="pending", index=True)
    progress = Column(Integer, default=0)
    progress_message = Column(String(500))
    total_items = Column(Integer, default=0)
    processed_items = Column(Integer, default=0)
    collected_items = Column(Integer, default=0)
    days_back = Column(Integer, default=30)
    max_runs = Column(Integer, default=100)
    duration_seconds = Column(Float, default=0)
    error_message = Column(Text)
    errors_json = Column(Text)
    started_at = Column(DateTime)
    completed_at = Column(DateTime)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        Index("ix_release_task_workflow_status", "workflow_id", "status"),
    )


class ReleaseSyncSchedule(Base):
    """发布件定时同步配置表（每工作流一条）"""
    __tablename__ = "release_sync_schedules"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=False, unique=True, index=True)
    sync_mode = Column(String(20), default="incremental")  # full / incremental / recent_days
    recent_days = Column(Integer, default=30)
    cron_expression = Column(String(50), default="0 2 * * *")
    is_active = Column(Boolean, default=False)
    last_triggered_at = Column(DateTime)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))
    updated_at = Column(DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC))


class ReleaseSnapshot(Base):
    """分阶段发布件快照（declared / resolved / observed）"""
    __tablename__ = "release_snapshots"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=False, index=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=True, index=True)
    github_run_id = Column(BigInteger)
    commit_sha = Column(String(40), nullable=False, index=True)
    branch = Column(String(255))
    phase = Column(String(20), nullable=False)
    revision = Column(Integer, nullable=False, default=1)
    snapshot_hash = Column(String(64), nullable=False)
    completeness = Column(Numeric(4, 3), default=0)
    source_coverage = Column(JSON)
    env_context = Column(JSON)
    generated_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))
    updated_at = Column(DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint(
            "workflow_id",
            "commit_sha",
            "phase",
            name="uq_release_snapshot_commit_phase",
        ),
        Index("ix_release_snapshot_workflow_generated", "workflow_id", "generated_at"),
    )


class ReleaseSnapshotItem(Base):
    """快照条目，保留版本变体、主条目与冲突状态"""
    __tablename__ = "release_snapshot_items"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    snapshot_id = Column(BigInteger, ForeignKey("release_snapshots.id"), nullable=False, index=True)
    component_name = Column(String(255), nullable=False, index=True)
    raw_version = Column(String(150), nullable=False)
    public_version = Column(String(100))
    local_version = Column(String(50))
    variant = Column(String(50), default="unknown")
    is_pinned = Column(Boolean, default=False)
    version_constraint = Column(String(255))
    component_category = Column(String(50))
    repository_url = Column(String(500))
    primary_item = Column(Boolean, default=False)
    primary_reason = Column(String(255))
    conflict_status = Column(String(30), default="ok")
    confidence = Column(Numeric(4, 3), default=1)
    parse_ok = Column(Boolean, default=True)
    parse_note = Column(String(255))
    extra = Column(JSON)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        Index("ix_release_snapshot_item_component_version", "component_name", "public_version"),
    )


class ReleaseSnapshotItemSource(Base):
    """快照条目的来源证据"""
    __tablename__ = "release_snapshot_item_sources"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    item_id = Column(BigInteger, ForeignKey("release_snapshot_items.id"), nullable=False, index=True)
    source_type = Column(String(100), nullable=False)
    source_file = Column(String(500))
    source_line = Column(Text)
    source_ref = Column(String(500))
    commit_sha = Column(String(40))
    confidence = Column(Numeric(4, 3), default=1)
    collected_at = Column(DateTime, nullable=False)


class ReleaseCompatRule(Base):
    """配套关系规则库"""
    __tablename__ = "release_compat_rules"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    rule_name = Column(String(255), nullable=False, unique=True)
    repo_owner = Column(String(100))
    repo_name = Column(String(100))
    left_component = Column(String(255), nullable=False)
    left_constraint = Column(String(255))
    right_component = Column(String(255), nullable=False)
    right_constraint = Column(String(255))
    relation = Column(String(30), nullable=False)
    env_constraints = Column(JSON)
    severity = Column(String(20), nullable=False, default="warn")
    status = Column(String(20), nullable=False, default="draft")
    source = Column(String(50), nullable=False, default="manual")
    source_ref = Column(String(500))
    confidence = Column(Numeric(4, 3), nullable=False, default=1)
    effective_from = Column(DateTime)
    effective_to = Column(DateTime)
    notes = Column(Text)
    created_by = Column(String(255))
    updated_by = Column(String(255))
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))
    updated_at = Column(DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC))

    __table_args__ = (
        Index("ix_release_compat_rule_left", "left_component", "status"),
        Index("ix_release_compat_rule_right", "right_component", "status"),
        Index("ix_release_compat_rule_repo", "repo_owner", "repo_name"),
    )


class ReleaseCompatFinding(Base):
    """配套规则判定结果（P0-3 写入）"""
    __tablename__ = "release_compat_findings"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    snapshot_id = Column(BigInteger, ForeignKey("release_snapshots.id"), nullable=False, index=True)
    rule_id = Column(BigInteger, ForeignKey("release_compat_rules.id"), nullable=True, index=True)
    left_component = Column(String(255))
    right_component = Column(String(255))
    status = Column(String(20), nullable=False)
    severity = Column(String(20), nullable=False)
    confidence = Column(Numeric(4, 3))
    message = Column(Text)
    evidence = Column(JSON)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))


class ReleasePreflightResult(Base):
    """配套预检结果"""
    __tablename__ = "release_preflight_results"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=False, index=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=True, index=True)
    commit_sha = Column(String(40), nullable=False, index=True)
    branch = Column(String(255))
    pr_number = Column(Integer)
    status = Column(String(20), nullable=False)
    block_count = Column(Integer, nullable=False, default=0)
    warn_count = Column(Integer, nullable=False, default=0)
    info_count = Column(Integer, nullable=False, default=0)
    pass_count = Column(Integer, nullable=False, default=0)
    phase_summary = Column(JSON)
    env_context = Column(JSON)
    report = Column(JSON)
    created_by = Column(String(255))
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), index=True)


class ReleaseGateConfig(Base):
    """配套门禁配置（P1-A）"""
    __tablename__ = "release_gate_configs"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    repo_owner = Column(String(100))
    repo_name = Column(String(100))
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=True, index=True)
    branch_pattern = Column(String(255), nullable=False, default="")
    mode = Column(String(20), nullable=False, default="warn")
    min_confidence = Column(Numeric(4, 3), nullable=False, default=0.8)
    exempt_labels = Column(JSON)
    block_finding_types = Column(JSON)
    notes = Column(String(500))
    created_by = Column(String(255))
    updated_by = Column(String(255))
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))
    updated_at = Column(
        DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC)
    )

    __table_args__ = (
        UniqueConstraint(
            "repo_owner",
            "repo_name",
            "workflow_id",
            "branch_pattern",
            name="uq_release_gate_config_scope",
        ),
        Index("ix_release_gate_config_repo", "repo_owner", "repo_name"),
    )


class ReleaseGateDecision(Base):
    """配套门禁决策记录（P1-A）"""
    __tablename__ = "release_gate_decisions"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    preflight_id = Column(
        BigInteger, ForeignKey("release_preflight_results.id"), nullable=False, index=True
    )
    workflow_id = Column(BigInteger, ForeignKey("release_workflows.id"), nullable=False, index=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=True, index=True)
    commit_sha = Column(String(40), nullable=False, index=True)
    pr_number = Column(Integer, index=True)
    mode = Column(String(20), nullable=False)
    decision = Column(String(20), nullable=False)
    exempted = Column(Boolean, nullable=False, default=False)
    exemption_source = Column(String(255))
    reason = Column(String(1000))
    details = Column(JSON)
    github_check_run_id = Column(BigInteger)
    github_comment_id = Column(BigInteger)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), index=True)


class ReleaseAttributionFinding(Base):
    """配套失败溯源结论（P1-C）"""
    __tablename__ = "release_attribution_findings"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=False, index=True)
    snapshot_id = Column(BigInteger, ForeignKey("release_snapshots.id"), nullable=True)
    rule_id = Column(BigInteger, ForeignKey("release_compat_rules.id"), nullable=True)
    component_name = Column(String(255))
    verdict = Column(String(20), nullable=False)
    confidence = Column(Numeric(4, 3))
    candidate_commits = Column(JSON)
    candidate_prs = Column(JSON)
    authors = Column(JSON)
    reviewers = Column(JSON)
    evidence = Column(JSON)
    counter_evidence = Column(JSON)
    verdict_reason = Column(String(1000))
    generated_at = Column(DateTime, nullable=False, default=lambda: datetime.now(UTC))
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint(
            "run_id",
            "component_name",
            "rule_id",
            name="uq_release_attr_run_component_rule",
        ),
    )


class ReleaseRuntimeSignal(Base):
    """运行期配套失败信号（P1-B）"""
    __tablename__ = "release_runtime_signals"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=False, index=True)
    snapshot_id = Column(BigInteger, ForeignKey("release_snapshots.id"), nullable=True)
    preflight_id = Column(BigInteger, ForeignKey("release_preflight_results.id"), nullable=True)
    finding_id = Column(BigInteger, ForeignKey("release_compat_findings.id"), nullable=True)
    signal_type = Column(String(50), nullable=False)
    component_name = Column(String(255), index=True)
    matched_line = Column(String(500))
    line_hash = Column(String(32), nullable=False)
    predicted = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint("run_id", "line_hash", name="uq_release_runtime_run_signal"),
    )


class ReleaseRuleCandidate(Base):
    """从历史快照挖掘的候选配套规则（P2-A）"""
    __tablename__ = "release_rule_candidates"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    rule_name = Column(String(255), nullable=False)
    candidate_hash = Column(String(32), nullable=False, unique=True)
    left_component = Column(String(255), nullable=False)
    right_component = Column(String(255), nullable=False)
    relation = Column(String(30), nullable=False)
    left_constraint = Column(String(255))
    right_constraint = Column(String(255))
    env_constraints = Column(JSON)
    severity = Column(String(20), nullable=False, default="warn")
    confidence = Column(Numeric(4, 3), nullable=False, default=0.5)
    support = Column(Integer, nullable=False, default=0)
    left_count = Column(Integer, nullable=False, default=0)
    consistency = Column(Numeric(4, 3))
    evidence = Column(JSON)
    status = Column(String(20), nullable=False, default="pending")
    source = Column(String(50), nullable=False, default="mining")
    accepted_rule_id = Column(
        BigInteger, ForeignKey("release_compat_rules.id"), nullable=True
    )
    created_at = Column(DateTime, default=lambda: datetime.now(UTC))
    updated_at = Column(
        DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC)
    )

    __table_args__ = (
        Index("ix_release_rule_candidate_status", "status"),
    )


class ReleaseLLMAnalysis(Base):
    """LLM 辅助失败解释结果（P2-B）"""
    __tablename__ = "release_llm_analyses"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    attribution_id = Column(
        BigInteger, ForeignKey("release_attribution_findings.id"), nullable=True, index=True
    )
    run_id = Column(BigInteger, ForeignKey("release_build_runs.id"), nullable=False, index=True)
    kind = Column(String(50), nullable=False, default="attribution_explain")
    provider = Column(String(50))
    model = Column(String(100))
    content = Column(JSON)
    raw_content = Column(Text)
    prompt_hash = Column(String(32))
    status = Column(String(20), nullable=False)
    error = Column(String(500))
    created_by = Column(String(255))
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), index=True)
