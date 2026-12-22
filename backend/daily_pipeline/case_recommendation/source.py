"""Read and order the merged pull requests for one recommendation window."""

from datetime import datetime

from infrastructure.clients.daily_pipeline_collection import DailyCollectionClient


async def collect_batch_pulls(
    client: DailyCollectionClient, branch: str, start: datetime, end: datetime,
) -> list[dict]:
    merged = await client.merged_pull_requests(branch, start, end, include_metadata=False)
    return [
        {"number": pull["pr_number"], "title": pull["title"][:250], "sha": pull["merge_sha"]}
        for pull in sorted(merged, key=lambda item: (item["merged_at"], item["pr_number"]))
    ]
