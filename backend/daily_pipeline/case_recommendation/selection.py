"""Apply Daily quota and availability rules to ranked recommendations."""

from collections import Counter

from daily_pipeline.cases import case_key
from infrastructure.persistence.daily_pipeline_tracking import is_case_fault_blocked


def recommended_rows(rows, ranked_ids, limits, failure_times):
    available = {
        case_key(row): row
        for row in rows
        if not row.is_daily and row.enabled and not is_case_fault_blocked(row, failure_times)
    }
    used = Counter(row.hardware for row in rows if row.is_daily)
    picked = []
    for key in dict.fromkeys(ranked_ids):
        row = available.get(key)
        if row is None:
            continue
        maximum = limits.get(row.hardware)
        if maximum is not None and used[row.hardware] >= maximum:
            continue
        picked.append(row)
        used[row.hardware] += 1
    return picked
