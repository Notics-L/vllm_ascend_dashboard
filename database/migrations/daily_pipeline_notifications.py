"""Initialize the recipient table and expire stale deliveries for previously closed Issues."""
from infrastructure.db.base import engine
from infrastructure.persistence.daily_pipeline_tracking import discard_closed_issue_notifications
from infrastructure.persistence.models import DailyPipelineNotificationRecipient


async def run():
    async with engine.begin() as conn:
        await conn.run_sync(DailyPipelineNotificationRecipient.__table__.create, checkfirst=True)
        await discard_closed_issue_notifications(conn)
