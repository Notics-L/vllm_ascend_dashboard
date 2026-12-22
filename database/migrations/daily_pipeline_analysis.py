"""Create the durable Daily advisory queue and conversation history."""

from sqlalchemy import inspect, text

from infrastructure.db.base import engine
from infrastructure.persistence.models.daily_pipeline_tracking import (
    DailyAnalysisEvaluation,
    DailyAnalysisTurn,
    DailyRecommendationInterception,
)


async def run():
    async with engine.begin() as conn:
        table = DailyAnalysisTurn.__table__
        await conn.run_sync(table.create, checkfirst=True)
        reviews = DailyAnalysisEvaluation.__table__
        await conn.run_sync(reviews.create, checkfirst=True)
        hits = DailyRecommendationInterception.__table__
        await conn.run_sync(hits.create, checkfirst=True)
        if conn.dialect.name == "mysql":
            fields = await conn.run_sync(lambda c: {col["name"]: col for col in inspect(c).get_columns(reviews.name)})
            if "deleted_at" not in fields:
                await conn.execute(text("ALTER TABLE daily_pipeline_analysis_evaluations ADD deleted_at DATETIME(6) NULL"))
            hit_fields = await conn.run_sync(lambda c: {col["name"] for col in inspect(c).get_columns(hits.name)})
            if "deleted_at" not in hit_fields:
                await conn.execute(text(
                    "ALTER TABLE daily_pipeline_recommendation_interceptions ADD deleted_at DATETIME(6) NULL"
                ))
            # No INSERT ... SELECT: only new completions should enter the evaluation queue.
            if "recorded_at" not in fields:
                await conn.execute(text("ALTER TABLE daily_pipeline_analysis_evaluations ADD recorded_at DATETIME(6) NULL"))
            if not fields["reviewer"]["nullable"]:
                await conn.execute(text("ALTER TABLE daily_pipeline_analysis_evaluations MODIFY reviewer VARCHAR(255) NULL"))
            columns = await conn.run_sync(lambda c: inspect(c).get_columns(table.name))
            if any(c["name"] == "answer" and str(c["type"]).upper() == "TEXT" for c in columns):
                await conn.execute(text("ALTER TABLE daily_pipeline_analysis_turns MODIFY answer MEDIUMTEXT NULL"))


if __name__ == "__main__":
    import asyncio

    async def main():
        try:
            await run()
        finally:
            await engine.dispose()

    asyncio.run(main())
