#!/usr/bin/env python3
"""Staff moderation analytics and report priority scoring engine."""

from __future__ import annotations

import json
import sys
from collections import Counter
from typing import Any

try:
    from .utils import parse_iso_utc
except ImportError:
    from utils import parse_iso_utc


def staff_analytics(payload: dict[str, Any]) -> dict[str, Any]:
    reports = payload.get("reports") or []
    total = len(reports)
    open_reports = [r for r in reports if r.get("status") in ("open", "under_review")]
    resolved = [r for r in reports if r.get("resolved_at")]

    res_hours: list[float] = []
    for r in resolved:
        c_at = parse_iso_utc(r.get("created_at"))
        r_at = parse_iso_utc(r.get("resolved_at"))
        if c_at and r_at and r_at >= c_at:
            res_hours.append((r_at - c_at).total_seconds() / 3600.0)

    avg_hours = round(sum(res_hours) / len(res_hours), 1) if res_hours else 0.0
    categories = Counter(str(r.get("category") or "Other") for r in reports)
    top_category = categories.most_common(1)[0][0] if categories else "None"
    open_rate_pct = round((len(open_reports) / total) * 100, 1) if total else 0.0

    category_weights = {
        "Safety Concern": 35,
        "Fake Identity": 30,
        "Fake Event": 25,
        "Suspicious Behavior": 25,
        "Misleading Info": 15,
    }
    priority_scores: dict[str, int] = {}
    for r in reports:
        rid = str(r.get("id"))
        base = category_weights.get(str(r.get("category") or ""), 10)
        if r.get("status") == "under_review":
            base += 25
        elif r.get("status") == "open":
            base += 15
        active_cnt = int(r.get("target_active_reports") or 0)
        score = min(100, base + min(40, active_cnt * 12))
        priority_scores[rid] = score

    return {
        "engine": f"Python {sys.version_info.major}.{sys.version_info.minor}",
        "total_reports": total,
        "open_count": len(open_reports),
        "open_rate_pct": open_rate_pct,
        "avg_resolution_hours": avg_hours,
        "top_category": top_category,
        "priority_scores": priority_scores,
    }


def main() -> int:
    raw_in = sys.stdin.read()
    payload = json.loads(raw_in) if raw_in.strip() else {}
    sys.stdout.write(json.dumps(staff_analytics(payload)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
