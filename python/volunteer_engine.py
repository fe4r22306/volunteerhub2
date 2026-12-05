#!/usr/bin/env python3
"""
Volunteer Hub — Python Analytics, Matching & Safe CSV Export Engine
Runs under Python 3.11+ via stdin JSON -> stdout JSON/CSV.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import re
import sys
from collections import Counter
from typing import Any


FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def split_tokens(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [tok.strip() for tok in re.split(r"[,;|/]+", str(raw)) if tok.strip()]


def sanitize_csv_cell(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).replace("\r\n", " ").replace("\n", " ").replace("\r", " ")
    if text and text[0] in FORMULA_PREFIXES:
        return "'" + text
    return text


def parse_iso_utc(raw: str | None) -> dt.datetime | None:
    if not raw:
        return None
    s = str(raw).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError:
        return None


def match_opportunities(payload: dict[str, Any]) -> dict[str, Any]:
    volunteer = payload.get("volunteer") or {}
    events = payload.get("events") or []

    vol_skills = split_tokens(volunteer.get("skills"))
    vol_skills_lower = [s.lower() for s in vol_skills]
    vol_city = str(volunteer.get("location_city") or "").strip().lower()
    city_head = vol_city.split(",")[0].strip() if vol_city else ""
    is_verified = str(volunteer.get("verification_status") or "").lower() == "verified"

    scores: dict[str, dict[str, Any]] = {}
    for ev in events:
        ev_id = str(ev.get("id"))
        req_skills = split_tokens(ev.get("skills_needed"))
        matched_skills: list[str] = []

        if req_skills:
            for req in req_skills:
                req_l = req.lower()
                if any(req_l == vs or req_l in vs or vs in req_l for vs in vol_skills_lower):
                    matched_skills.append(req)
            skill_pts = round((len(matched_skills) / len(req_skills)) * 60)
        else:
            skill_pts = 40 if vol_skills_lower else 25

        ev_loc = str(ev.get("location") or "").strip().lower()
        loc_match = bool(
            (vol_city and vol_city in ev_loc)
            or (city_head and len(city_head) >= 3 and city_head in ev_loc)
        )
        loc_pts = 20 if loc_match else 0
        verify_pts = (10 if is_verified else 0) + (
            10 if str(ev.get("org_verified") or "").lower() == "verified" else 0
        )

        total_score = max(0, min(100, int(skill_pts + loc_pts + verify_pts)))
        scores[ev_id] = {
            "match_score": total_score,
            "matched_skills": matched_skills,
            "location_match": loc_match,
        }

    return {"engine": f"Python {sys.version_info.major}.{sys.version_info.minor}", "scores": scores}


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
