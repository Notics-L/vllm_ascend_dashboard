"""Create and upgrade the Daily case recommendation schema."""

from sqlalchemy import inspect, text

from infrastructure.db.base import engine
from infrastructure.persistence.models import DailyCaseRecommendationBatch, DailyPipelineTestCase, DailyScheduledDispatch


async def run() -> None:
    async with engine.begin() as conn:
        await conn.run_sync(DailyCaseRecommendationBatch.__table__.create, checkfirst=True)
        await conn.run_sync(DailyScheduledDispatch.__table__.create, checkfirst=True)
        batch_columns = await conn.run_sync(
            lambda sync: inspect(sync).get_columns(DailyCaseRecommendationBatch.__tablename__)
        )
        if not any(column["name"] == "requested_manually" for column in batch_columns):
            await conn.execute(text(
                "ALTER TABLE daily_pipeline_case_recommendation_batches "
                "ADD COLUMN requested_manually BOOLEAN NOT NULL DEFAULT 0"
            ))
        columns = await conn.run_sync(
            lambda sync: inspect(sync).get_columns(DailyPipelineTestCase.__tablename__)
        )
        if not any(column["name"] == "is_agent_recommended" for column in columns):
            await conn.execute(text(
                "ALTER TABLE daily_pipeline_test_cases "
                "ADD COLUMN is_agent_recommended BOOLEAN NOT NULL DEFAULT 0"
            ))
