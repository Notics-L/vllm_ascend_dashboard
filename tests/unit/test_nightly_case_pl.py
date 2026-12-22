"""Unit tests for Nightly case PL mapping, persistence, and failure-tracking propagation."""

from __future__ import annotations

import io
from datetime import date

import pytest
from openpyxl import load_workbook
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from api.v1.ci import _resolve_live_daily_failure_metadata, _serialize_daily_failure_job
from infrastructure.persistence.models import (
    DailyFailureRecord,
    ModelFoMapping,
    NightlyTestCase,
)
from services.ci_nightly_config import (
    NIGHTLY_CASE_EXPORT_HEADERS,
    _query_filtered_nightly_cases,
    _serialize_case_row,
    export_nightly_config_cases_xlsx,
    import_nightly_config_cases_file,
    sync_nightly_cases_from_yaml_content,
    update_nightly_case_model_fo,
    update_nightly_case_pl,
)
from tooling.model_fo_mapping import (
    load_model_fo_and_pl_mappings,
    load_model_fo_mappings,
    load_model_pl_mappings,
    set_case_model_fo_mapping,
    set_case_pl_mapping,
)


class _AsyncSessionAdapter:
    """Thin async wrapper over an in-memory sync SQLAlchemy Session for unit tests."""

    def __init__(self, session: Session):
        self._session = session

    async def execute(self, stmt, *args, **kwargs):
        return self._session.execute(stmt, *args, **kwargs)

    def add(self, obj) -> None:
        self._session.add(obj)

    async def delete(self, obj) -> None:
        self._session.delete(obj)

    async def flush(self) -> None:
        self._session.flush()

    async def commit(self) -> None:
        self._session.commit()

    async def close(self) -> None:
        self._session.close()


def _create_sqlite_session():
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        ModelFoMapping.__table__.create(conn, checkfirst=True)
        NightlyTestCase.__table__.create(conn, checkfirst=True)
        DailyFailureRecord.__table__.create(conn, checkfirst=True)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    return engine, _AsyncSessionAdapter(factory())


@pytest.mark.asyncio
async def test_model_fo_and_pl_mappings_preserve_each_other() -> None:
    engine, db = _create_sqlite_session()
    try:
        # 1) Setting PL alone creates row with empty model_fo
        assert await set_case_pl_mapping(db, "Qwen3-8B-w8a8sc-310p", "张PL") is True  # type: ignore[arg-type]
        await db.commit()
        assert await load_model_fo_mappings(db) == {}  # type: ignore[arg-type]
        assert await load_model_pl_mappings(db) == {"qwen3-8b-w8a8sc-310p": "张PL"}  # type: ignore[arg-type]

        # 2) Setting FO preserves existing PL
        assert await set_case_model_fo_mapping(db, "Qwen3-8B-w8a8sc-310p", "李FO") is True  # type: ignore[arg-type]
        await db.commit()
        fo_map, pl_map = await load_model_fo_and_pl_mappings(db)  # type: ignore[arg-type]
        assert fo_map == {"qwen3-8b-w8a8sc-310p": "李FO"}
        assert pl_map == {"qwen3-8b-w8a8sc-310p": "张PL"}

        # 3) Clearing FO keeps the row and preserves PL
        assert await set_case_model_fo_mapping(db, "Qwen3-8B-w8a8sc-310p", "") is True  # type: ignore[arg-type]
        await db.commit()
        fo_map, pl_map = await load_model_fo_and_pl_mappings(db)  # type: ignore[arg-type]
        assert fo_map == {}
        assert pl_map == {"qwen3-8b-w8a8sc-310p": "张PL"}

        # 4) Clearing PL when FO is empty removes the mapping row cleanly
        assert await set_case_pl_mapping(db, "Qwen3-8B-w8a8sc-310p", "") is True  # type: ignore[arg-type]
        await db.commit()
        rows = (await db.execute(select(ModelFoMapping))).scalars().all()
        assert rows == []
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_recipe_sync_and_search_keep_original_case_key() -> None:
    engine, db = _create_sqlite_session()
    try:
        source = """
a5:
  multi_node:
    test_config:
      - name: demo
        config_file_path: demo.yaml
        run-on-recipe: true
"""
        await sync_nightly_cases_from_yaml_content(db, branch="main", raw_yaml=source)
        await db.commit()
        _, _, filters, _ = await _query_filtered_nightly_cases(
            db, ref="main", coverage="", keyword="demo-Recipe", fo_map={}, pl_map={},
        )
        query = select(NightlyTestCase).where(*filters)
        row = (await db.execute(query)).scalar_one()
        item = _serialize_case_row(row, {}, {})
        assert item["name"] == "demo" and item["run_on_recipe"] is True
        stats = await sync_nightly_cases_from_yaml_content(
            db, branch="main", raw_yaml=source.replace("run-on-recipe: true", ""),
        )
        await db.commit()
        assert stats["updated"] == 1 and stats["created"] == 0
        assert (await db.execute(query)).scalar_one_or_none() is None
        assert (await db.execute(select(NightlyTestCase))).scalar_one().run_on_recipe is False
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_update_nightly_case_pl_syncs_cases_and_daily_failures() -> None:
    engine, db = _create_sqlite_session()
    try:
        yaml_text = """
a2:
  single_node:
    test_config:
      - name: gemma4
        os: linux-aarch64-a2b3-4
        config_file_path: Gemma4.yaml
"""
        stats = await sync_nightly_cases_from_yaml_content(db, branch="main", raw_yaml=yaml_text)  # type: ignore[arg-type]
        assert stats["created"] == 1
        await db.commit()

        failure = DailyFailureRecord(
            report_date=date(2026, 12, 21),
            source_branch="main",
            workflow_name="Nightly-A2",
            job_name="single-node (main, Gemma4.yaml) / gemma4",
            run_id=99001,
            job_id=88001,
            conclusion="failure",
            hardware="A2",
            display_name="gemma4",
            test_model="Gemma4.yaml",
        )
        db.add(failure)
        await db.commit()

        fo_res = await update_nightly_case_model_fo(db, name="gemma4", model_fo="薛桐垚")  # type: ignore[arg-type]
        pl_res = await update_nightly_case_pl(db, name="gemma4", pl="王PL")  # type: ignore[arg-type]
        assert fo_res == {"name": "gemma4", "model_fo": "薛桐垚"}
        assert pl_res == {"name": "gemma4", "pl": "王PL"}

        case_row = (await db.execute(select(NightlyTestCase))).scalar_one()
        assert case_row.model_fo == "薛桐垚"
        assert case_row.pl == "王PL"

        fo_map, pl_map = await load_model_fo_and_pl_mappings(db)  # type: ignore[arg-type]
        serialized_case = _serialize_case_row(case_row, fo_map, pl_map)
        assert serialized_case["model_fo"] == "薛桐垚"
        assert serialized_case["pl"] == "王PL"

        refreshed_failure = (await db.execute(select(DailyFailureRecord))).scalar_one()
        assert refreshed_failure.model_fo == "薛桐垚"
        assert refreshed_failure.owner_group_pl == "王PL"

        live_fos, live_pls = await _resolve_live_daily_failure_metadata(db, [refreshed_failure])  # type: ignore[arg-type]
        dto = _serialize_daily_failure_job(refreshed_failure, live_fos, live_pls)
        assert dto.model_fo == "薛桐垚"
        assert dto.owner_group_pl == "王PL"

        # Re-syncing YAML preserves both FO and PL from model_fo_mappings
        stats_branch = await sync_nightly_cases_from_yaml_content(
            db, branch="releases/v0.35.0rc", raw_yaml=yaml_text  # type: ignore[arg-type]
        )
        assert stats_branch["created"] == 1
        await db.commit()
        branch_case = (
            await db.execute(
                select(NightlyTestCase).where(NightlyTestCase.source_branch == "releases/v0.35.0rc")
            )
        ).scalar_one()
        assert branch_case.model_fo == "薛桐垚"
        assert branch_case.pl == "王PL"
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_export_and_import_nightly_cases_roundtrip() -> None:
    engine, db = _create_sqlite_session()
    try:
        yaml_text = """
a2:
  single_node:
    test_config:
      - name: gemma4
        os: linux-aarch64-a2b3-4
        config_file_path: Gemma4.yaml
        run-on-recipe: true
      - name: qwen3-vl-32b
        os: linux-aarch64-a2b3-4
        config_file_path: Qwen3-VL-32B.yaml
"""
        await sync_nightly_cases_from_yaml_content(db, branch="main", raw_yaml=yaml_text)  # type: ignore[arg-type]
        await sync_nightly_cases_from_yaml_content(db, branch="releases/v0.35.0rc", raw_yaml=yaml_text)  # type: ignore[arg-type]
        await db.commit()

        await update_nightly_case_model_fo(db, name="gemma4", model_fo="旧FO")  # type: ignore[arg-type]
        await update_nightly_case_pl(db, name="gemma4", pl="旧PL")  # type: ignore[arg-type]

        db.add(
            DailyFailureRecord(
                report_date=date(2026, 12, 21),
                source_branch="main",
                workflow_name="Nightly-A2",
                job_name="single-node (main, Gemma4.yaml) / gemma4",
                run_id=50001,
                job_id=60001,
                conclusion="failure",
                hardware="A2",
                display_name="gemma4",
                test_model="Gemma4.yaml",
            )
        )
        await db.commit()

        # 1) Export Excel and verify headers + data
        xlsx_bytes, filename, row_count = await export_nightly_config_cases_xlsx(
            db,  # type: ignore[arg-type]
            branch="main",
        )
        assert filename == "nightly_cases_main.xlsx"
        assert row_count == 2

        wb = load_workbook(io.BytesIO(xlsx_bytes))
        ws = wb.active
        assert ws is not None
        rows = list(ws.iter_rows(values_only=True))
        assert tuple(rows[0]) == NIGHTLY_CASE_EXPORT_HEADERS
        assert rows[1][0] == "gemma4"
        assert rows[1][4] == "旧FO"
        assert rows[1][5] == "旧PL"
        assert rows[1][6] == "true"
        assert rows[2][6] == "false"
        assert rows[2][0] == "qwen3-vl-32b"
        assert rows[2][4] in (None, "")
        assert rows[2][5] in (None, "")

        # 2) Importing unmodified export is an idempotent no-op
        noop_res = await import_nightly_config_cases_file(
            db,  # type: ignore[arg-type]
            content=xlsx_bytes,
            filename=filename,
        )
        assert noop_res["updated_cases"] == 0
        assert noop_res["unchanged"] == 2
        assert noop_res["unmatched_count"] == 0

        # 3) Modify exported Excel: update gemma4 FO/PL, fill BOTH FO and PL on brand-new qwen3-vl-32b (autoflush=False regression), add unknown typo row
        ws.cell(row=2, column=5, value="新FO")
        ws.cell(row=2, column=6, value="新PL")
        ws.cell(row=3, column=5, value="李FO")
        ws.cell(row=3, column=6, value="李PL")
        ws.append(["nonexistent-case", "A2单机", "x.yaml", "runner", "某FO", "某PL"])
        edited_buf = io.BytesIO()
        wb.save(edited_buf)
        wb.close()

        res = await import_nightly_config_cases_file(
            db,  # type: ignore[arg-type]
            content=edited_buf.getvalue(),
            filename="edited.xlsx",
        )
        assert res["updated_cases"] == 2
        assert res["updated_fo"] == 2
        assert res["updated_pl"] == 2
        assert res["unchanged"] == 0
        assert res["unmatched_count"] == 1
        assert res["unmatched_names"] == ["nonexistent-case"]

        # Verify DB & cross-branch & DailyFailureRecord propagation
        fo_map, pl_map = await load_model_fo_and_pl_mappings(db)  # type: ignore[arg-type]
        assert fo_map == {"gemma4": "新FO", "qwen3-vl-32b": "李FO"}
        assert pl_map == {"gemma4": "新PL", "qwen3-vl-32b": "李PL"}
        assert "nonexistent-case" not in fo_map

        gemma_rows = (
            await db.execute(select(NightlyTestCase).where(NightlyTestCase.job_name == "gemma4"))
        ).scalars().all()
        assert len(gemma_rows) == 2
        assert all(r.model_fo == "新FO" and r.pl == "新PL" for r in gemma_rows)

        failure_row = (await db.execute(select(DailyFailureRecord))).scalar_one()
        assert failure_row.model_fo == "新FO"
        assert failure_row.owner_group_pl == "新PL"

        # 4) CSV import with only PL column preserves existing FO
        csv_bytes = "用例名称,PL\ngemma4,张PL\n".encode("utf-8-sig")
        csv_res = await import_nightly_config_cases_file(
            db,  # type: ignore[arg-type]
            content=csv_bytes,
            filename="partial.csv",
        )
        assert csv_res["updated_cases"] == 1
        assert csv_res["updated_fo"] == 0
        assert csv_res["updated_pl"] == 1
        fo_map2, pl_map2 = await load_model_fo_and_pl_mappings(db)  # type: ignore[arg-type]
        assert fo_map2 == {"gemma4": "新FO", "qwen3-vl-32b": "李FO"}
        assert pl_map2["gemma4"] == "张PL"

        # 5) Invalid header raises ValueError
        with pytest.raises(ValueError, match="用例名称"):
            await import_nightly_config_cases_file(
                db,  # type: ignore[arg-type]
                content=b"bad_col,PL\nx,y\n",
                filename="bad.csv",
            )
    finally:
        await db.close()
        engine.dispose()
