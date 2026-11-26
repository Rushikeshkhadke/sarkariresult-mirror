#!/usr/bin/env python3
"""Build a compact jobs.json index from the mirrored Sarkari Result pages.

Run after the website-downloader scrape. Produces sarkariresult_backup/jobs.json
which the Telegram bot reads to match jobs against a user's age and education.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

from bs4 import BeautifulSoup, UnicodeDammit

ROOT = Path(__file__).resolve().parent
BACKUP = ROOT / "sarkariresult_backup"
OUT = BACKUP / "jobs.json"

SKIP_DIRS = {"cdn-cgi", "wp-content", "wp-includes", "_next", "assets"}

# Ordered from highest to lowest so a job can be tagged with every level it mentions.
EDU_PATTERNS = [
    ("PhD", r"\b(ph\.?d|doctorate)\b"),
    ("Postgraduate", r"\b(master|m\.?tech|mba|m\.?com|m\.?sc|m\.?ca|llm|post[\s-]?grad)\b"),
    ("Graduate", r"\b(bachelor|graduation|graduate|b\.?tech|b\.?e\b|b\.?ba|b\.?com|b\.?sc|b\.?ca|llb|b\.?ed)\b"),
    ("Diploma", r"\bdiploma\b"),
    ("12th", r"\b(12th|intermediate|10\+2|higher secondary|hsc)\b"),
    ("ITI", r"\biti\b"),
    ("10th", r"\b(10th|matric|matriculation|high school|class 10)\b"),
]


def clean(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


def first_number(value: str) -> int | None:
    match = re.search(r"(\d{1,2})", value)
    return int(match.group(1)) if match else None


def extract_qualification(soup: BeautifulSoup) -> str:
    """Prefer the vacancy-details table, whose header says Eligibility Criteria."""
    best = ""
    for table in soup.find_all("table"):
        text = clean(table.get_text(" ", strip=True))
        if "eligibility criteria" in text.lower() or re.search(r"qualification", text, re.I):
            if 40 < len(text) < 4000 and len(text) > len(best):
                best = text
    if best:
        return best[:600]

    for tag in soup.find_all(["h2", "h3", "h4", "h5", "h6", "td", "th"]):
        label = clean(tag.get_text(" ", strip=True))
        if len(label) < 100 and re.search(r"qualification", label, re.I):
            if "note" in label.lower():
                continue
            parent = tag.find_parent("table") or tag.parent
            text = clean(parent.get_text(" ", strip=True))
            if text:
                return text[:600]
    return ""


def education_levels(text: str) -> list[str]:
    lowered = text.lower()
    return [label for label, pattern in EDU_PATTERNS if re.search(pattern, lowered)]


def parse_page(path: Path) -> dict | None:
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        dammit = UnicodeDammit(raw, is_html=True)
        html = dammit.unicode_markup or raw.decode("utf-8", errors="replace")

    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript", "ins"]):
        tag.decompose()

    heading = soup.find("h1")
    title = clean(heading.get_text(" ", strip=True)) if heading else ""
    if not title and soup.title:
        title = clean(soup.title.get_text(" ", strip=True))
    if not title:
        return None

    text = clean(soup.get_text(" ", strip=True))

    age_min, age_max = None, None
    for item in soup.find_all("li"):
        line = clean(item.get_text(" ", strip=True))
        match = re.match(r"Minimum Age\s*:?\s*(\d{1,2})", line, re.I)
        if match:
            age_min = int(match.group(1))
        match = re.match(r"Maximum Age\s*:?\s*(\d{1,2})", line, re.I)
        if match:
            age_max = int(match.group(1))

    date_match = re.search(r"Post Date\s*:?\s*([A-Za-z]+\s+\d{1,2},\s+\d{4})", text, re.I)
    post_date = date_match.group(1) if date_match else None

    qualification = extract_qualification(soup)
    levels = education_levels(text)

    relative = path.relative_to(BACKUP)
    folder = relative.parent.as_posix()
    category = folder.split("/")[0] if "/" in folder else ("general" if folder == "." else folder)

    return {
        "title": title,
        "url": (folder.rstrip("/") + "/" if folder != "." else "") + "index.html",
        "category": category,
        "post_date": post_date,
        "age_min": age_min,
        "age_max": age_max,
        "qualification": qualification,
        "education_levels": levels,
    }


def main() -> None:
    jobs = []
    for path in sorted(BACKUP.rglob("index.html")):
        relative = path.relative_to(BACKUP)
        if any(part in SKIP_DIRS for part in relative.parts[:-1]):
            continue
        job = parse_page(path)
        if not job:
            continue
        # Category and static info pages have neither an age range nor an
        # eligibility table. Keep only pages that look like actual job posts.
        if job["age_min"] is None and job["age_max"] is None and not job["qualification"]:
            continue
        jobs.append(job)

    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "count": len(jobs),
        "jobs": jobs,
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {len(jobs)} jobs to {OUT}")


if __name__ == "__main__":
    main()
