"""Repository selection shared by contributor collection and credential validation."""

from infrastructure.core.config import settings


def resolve_contributor_repos() -> list[tuple[str, str]]:
    """解析需要采集的仓库列表。"""
    repos_cfg = settings.CONTRIBUTOR_REPOS.strip()
    if repos_cfg:
        parsed: list[tuple[str, str]] = []
        for entry in repos_cfg.split(","):
            entry = entry.strip()
            if "/" not in entry:
                continue
            parts = entry.split("/", 1)
            parsed.append((parts[0].strip(), parts[1].strip()))
        if parsed:
            return parsed
    return [(settings.GITHUB_OWNER, settings.GITHUB_REPO)]
