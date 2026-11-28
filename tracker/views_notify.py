"""Saved views with "Notify me of new matches": post a notification when a game newly matches.

Mirrors the dashboard's filter logic (dashboard/lib/metrics.ts: matches / growthOf / NUM_METRICS):
keep the two in sync. Runs hourly after the metrics refresh. The first check after a view is
saved only records the current matches, so you aren't flooded with everything that already matched.
"""
from __future__ import annotations

import json
import logging

import psycopg
from psycopg.rows import dict_row

from . import alerts

log = logging.getLogger("tracker.views_notify")

PERIOD_COL = {"24h": "growth_24h_pct", "7d": "growth_7d_pct", "15d": "growth_15d_pct",
              "30d": "growth_30d_pct", "first": "growth_since_first_seen_pct"}
PERIOD_MIN_DAYS = {"24h": 0, "7d": 7, "15d": 15, "30d": 30, "first": 0}


def _growth(r: dict, period: str):
    if r["low_data"] and period != "first":
        return None
    if PERIOD_MIN_DAYS.get(period, 0) and (r["days_since_created"] or 0) < PERIOD_MIN_DAYS[period]:
        return None
    return r.get(PERIOD_COL.get(period, "growth_7d_pct"))


METRICS = {
    "days": lambda r, p: r["days_since_created"],
    "ccu": lambda r, p: r["ccu"],
    "growth": _growth,
    "momentum": lambda r, p: None if r["low_data"] else r["momentum_pct"],
    "frompeak": lambda r, p: r["from_peak_pct"],
    "likes": lambda r, p: r["like_ratio_pct"],
    "favs": lambda r, p: r["favorites_per_1k_visits"],
    "session": lambda r, p: r["est_session_min"],
    "d1k": lambda r, p: r["days_to_1k"],
    "chartrank": lambda r, p: r["best_chart_rank_now"],
    "visits": lambda r, p: r["visits_per_day"],
    "newplayers": lambda r, p: r["new_players_per_day"],
    "hits": lambda r, p: r["creator_other_hits"],
    "groupsize": lambda r, p: r["group_member_count"],
    "passes": lambda r, p: r["pass_count"],
    "updated": lambda r, p: r["hours_since_update"],
}


def matches(r: dict, v: dict) -> bool:
    period = v.get("period") or "7d"
    kind = v.get("kind") or ""
    if kind == "new" and r["late_bloomer"]:
        return False
    if kind == "late" and not r["late_bloomer"]:
        return False
    if v.get("genre") and r["genre"] != v["genre"]:
        return False
    fmt = v.get("format") or ""
    if fmt.startswith("f:") and fmt[2:] not in (r["formats"] or []):
        return False
    if fmt.startswith("t:") and fmt[2:] not in (r["tags"] or []):
        return False
    chart = v.get("chart") or ""
    if chart == "any" and not r["chart_count_now"]:
        return False
    if chart == "up" and not r["on_up_and_coming"]:
        return False
    if chart == "trending" and "Top Trending" not in (r["charts_now"] or ""):
        return False
    if chart == "earning" and not r["on_top_earning"]:
        return False
    traffic = v.get("traffic") or ""
    if traffic == "steady" and r["traffic"] != "steady":
        return False
    if traffic == "nospiky" and r["traffic"] == "spiky":
        return False
    studio = v.get("studio") or ""
    members = r["group_member_count"] or 0
    if studio == "small" and r["creator_type"] == "Group" and members >= 1000:
        return False
    if studio == "big" and not (r["creator_type"] == "Group" and members >= 100_000):
        return False
    effort = v.get("effort") or ""
    if effort == "unset" and r["build_effort"]:
        return False
    if effort and effort != "unset" and r["build_effort"] != effort:
        return False
    search = (v.get("search") or "").lower()
    if search and search not in (r["name"] or "").lower() and search not in (r["creator_name"] or "").lower():
        return False
    for key, rng in (v.get("ranges") or {}).items():
        lo, hi = (rng or {}).get("min"), (rng or {}).get("max")
        if lo is None and hi is None or key not in METRICS:
            continue
        val = METRICS[key](r, period)
        if val is None:
            return False
        if lo is not None and val < lo:
            return False
        if hi is not None and val > hi:
            return False
    return True


def run(conn: psycopg.Connection) -> int:
    with conn.cursor() as cur:
        cur.execute("select id, name, filters, last_match_ids from saved_views where notify")
        views = cur.fetchall()
    if not views:
        return 0
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("select * from v_game_metrics")
        rows = cur.fetchall()
    sent = 0
    for vid, name, filters, last in views:
        v = filters if isinstance(filters, dict) else json.loads(filters or "{}")
        now_ids = [r["universe_id"] for r in rows if matches(r, v)]
        if last is not None:
            new = [r for r in rows if r["universe_id"] in set(now_ids) - set(last)]
            if new:
                new.sort(key=lambda r: r["ccu"] or 0, reverse=True)
                names = ", ".join(r["name"] for r in new[:5]) + (f" and {len(new) - 5} more" if len(new) > 5 else "")
                alerts.fire(conn, "view_match", names,
                            universe_id=new[0]["universe_id"] if len(new) == 1 else None,
                            title=f"{len(new)} new match{'es' if len(new) > 1 else ''} for “{name}”")
                sent += 1
        with conn.cursor() as cur:
            cur.execute("update saved_views set last_match_ids = %s where id = %s", (now_ids, vid))
        conn.commit()
    log.info("saved views checked: %d, notifications: %d", len(views), sent)
    return sent
