#!/usr/bin/env python3
"""
Volunteer Hub — Unified Python CLI Dispatcher
Delegates to dedicated modules: matching.py, analytics.py, csv_export.py, utils.py.
"""

from __future__ import annotations

import json
import sys

try:
    from .analytics import staff_analytics
    from .csv_export import export_org_attendance_csv, export_reports_csv
    from .matching import match_opportunities
    from .utils import parse_iso_utc, sanitize_csv_cell, split_tokens
except ImportError:
    from analytics import staff_analytics
    from csv_export import export_org_attendance_csv, export_reports_csv
    from matching import match_opportunities
    from utils import parse_iso_utc, sanitize_csv_cell, split_tokens

__all__ = [
    "export_org_attendance_csv",
    "export_reports_csv",
    "match_opportunities",
    "parse_iso_utc",
    "sanitize_csv_cell",
    "split_tokens",
    "staff_analytics",
]


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: volunteer_engine.py <command>\n")
        return 2

    command = sys.argv[1].strip()
    raw_in = sys.stdin.read()
    payload = json.loads(raw_in) if raw_in.strip() else {}

    if command == "match_opportunities":
        sys.stdout.write(json.dumps(match_opportunities(payload)))
        return 0
    if command == "staff_analytics":
        sys.stdout.write(json.dumps(staff_analytics(payload)))
        return 0
    if command == "export_reports_csv":
        sys.stdout.write(export_reports_csv(payload))
        return 0
    if command == "export_org_attendance_csv":
        sys.stdout.write(export_org_attendance_csv(payload))
        return 0

    sys.stderr.write(f"Unknown command: {command}\n")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
