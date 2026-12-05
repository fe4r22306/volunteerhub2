#!/usr/bin/env python3
"""Safe CSV export generator with formula-injection protection."""

from __future__ import annotations

import csv
import io
import json
import sys
from typing import Any

try:
    from .utils import sanitize_csv_cell
except ImportError:
    from utils import sanitize_csv_cell


def export_reports_csv(payload: dict[str, Any]) -> str:
    reports = payload.get("reports") or []
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(
        [
            "Report ID",
            "Status",
            "Category",
            "Target Type",
            "Target",
            "Active Reports on Target",
            "Reporter",
            "Reporter Role",
            "Description",
            "Created At",
            "Resolved At",
        ]
    )
    for r in reports:
        writer.writerow(
            [
                sanitize_csv_cell(r.get("id")),
                sanitize_csv_cell(r.get("status")),
                sanitize_csv_cell(r.get("category")),
                sanitize_csv_cell(r.get("target_type")),
                sanitize_csv_cell(r.get("target_label")),
                sanitize_csv_cell(r.get("target_active_reports")),
                sanitize_csv_cell(r.get("reporter_name")),
                sanitize_csv_cell(r.get("reporter_role")),
                sanitize_csv_cell(r.get("description")),
                sanitize_csv_cell(r.get("created_at")),
                sanitize_csv_cell(r.get("resolved_at") or ""),
            ]
        )
    return buf.getvalue()


def export_org_attendance_csv(payload: dict[str, Any]) -> str:
    applicants = payload.get("applicants") or []
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(
        [
            "Application ID",
            "Volunteer Name",
            "Email",
            "Phone",
            "Event Title",
            "Role",
            "ID Status",
            "Application Status",
            "Checked In",
            "Checked Out",
            "Logged Hours",
            "Attendance Method",
        ]
    )
    for a in applicants:
        full_name = f"{a.get('first_name') or ''} {a.get('last_name') or ''}".strip()
        writer.writerow(
            [
                sanitize_csv_cell(a.get("application_id")),
                sanitize_csv_cell(full_name),
                sanitize_csv_cell(a.get("email")),
                sanitize_csv_cell(a.get("phone")),
                sanitize_csv_cell(a.get("event_title")),
                sanitize_csv_cell(a.get("interest_role") or "General"),
                sanitize_csv_cell(a.get("verification_status")),
                sanitize_csv_cell(a.get("application_status")),
                sanitize_csv_cell(a.get("checked_in_at") or ""),
                sanitize_csv_cell(a.get("checked_out_at") or ""),
                sanitize_csv_cell(a.get("logged_hours") or 0),
                sanitize_csv_cell(a.get("attendance_method") or ""),
            ]
        )
    return buf.getvalue()


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: csv_export.py <export_reports_csv|export_org_attendance_csv>\n")
        return 2

    command = sys.argv[1].strip()
    raw_in = sys.stdin.read()
    payload = json.loads(raw_in) if raw_in.strip() else {}

    if command == "export_reports_csv":
        sys.stdout.write(export_reports_csv(payload))
        return 0
    if command == "export_org_attendance_csv":
        sys.stdout.write(export_org_attendance_csv(payload))
        return 0

    sys.stderr.write(f"Unknown CSV export command: {command}\n")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
