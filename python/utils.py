"""Shared text, CSV-safety, and ISO datetime utilities for Volunteer Hub."""

from __future__ import annotations

import datetime as dt
import re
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
