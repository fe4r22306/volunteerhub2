#!/usr/bin/env python3
"""Volunteer opportunity matching and scoring engine."""

from __future__ import annotations

import json
import sys
from typing import Any

try:
    from .utils import split_tokens
except ImportError:
    from utils import split_tokens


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


def main() -> int:
    raw_in = sys.stdin.read()
    payload = json.loads(raw_in) if raw_in.strip() else {}
    sys.stdout.write(json.dumps(match_opportunities(payload)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
