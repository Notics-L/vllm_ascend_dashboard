#!/usr/bin/env python3
"""Refresh the bundled cluster inventory from the upstream docs snapshot.

Usage:
    python scripts/sync_cluster_inventory.py [url]
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(ROOT / "backend"))

from resource_dashboard.cluster_inventory import refresh_inventory  # noqa: E402


def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 else None
    result = asyncio.run(refresh_inventory(url))
    stats = result["stats"]
    print(
        f"inventory refreshed: clusters={stats['clusters']} nodes={stats['nodes']} "
        f"cards={stats['cards']} models={stats['models']} projects={stats['projects']} "
        f"runners={stats['runners']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
