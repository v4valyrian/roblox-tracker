"""Settings, read from environment variables (or a local .env file)."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv() -> None:
    """Minimal .env loader: KEY=VALUE lines, existing env vars win."""
    path = ROOT / ".env"
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


_load_dotenv()


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    return int(raw) if raw else default


DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
ALERT_WEBHOOK_URL = os.environ.get("ALERT_WEBHOOK_URL", "").strip()

TRACK_INTERVAL_MIN = _int("TRACK_INTERVAL_MIN", 60)
# Discovery adds games launched within this many days.
DISCOVERY_MAX_AGE_DAYS = _int("MAX_GAME_AGE_DAYS", 60)
# Past this age a game is only kept if it is still rising (keep-or-drop rule in maintain):
# 7-day growth >= KEEP_GROWTH_PCT, or on a momentum chart. Otherwise it's dropped
# (status aged_out: no more tracking, history kept, hidden from the dashboard).
TRACK_MAX_AGE_DAYS = _int("TRACK_MAX_AGE_DAYS", 60)
KEEP_GROWTH_PCT = _int("KEEP_GROWTH_PCT", 20)
# Games added (or brought back) recently get this long before they can be dropped,
# so 7-day growth has time to be measured.
NEW_GAME_GRACE_DAYS = _int("NEW_GAME_GRACE_DAYS", 14)
# Games on these charts are added whatever their age ("late bloomers").
LATE_BLOOMER_SORTS = {"up-and-coming"}
# Being on any of these charts in the last 24h keeps an old game tracked, and brings a
# dropped (aged out) game back. Keep the SQL and the Python check in step.
MOMENTUM_SORTS_SQL = "(cp.sort_id in ('up-and-coming', 'top-trending') or left(cp.sort_id, 12) = 'trending-in-')"


def is_momentum_sort(sort_id: str) -> bool:
    return sort_id in ("up-and-coming", "top-trending") or sort_id.startswith("trending-in-")


# Weekly re-check of dropped games (jobs/recheck.py, run by the daily workflow): a dropped game
# comes back when its players now are COMEBACK_GROWTH_PCT above its last tracked week's average
# and at least COMEBACK_MIN_PLAYERS. Runs when the last re-check is RECHECK_EVERY_DAYS old.
RECHECK_EVERY_DAYS = _int("RECHECK_EVERY_DAYS", 7)
COMEBACK_GROWTH_PCT = _int("COMEBACK_GROWTH_PCT", 50)
COMEBACK_MIN_PLAYERS = _int("COMEBACK_MIN_PLAYERS", 50)
# Space saver: 0 = off (every game tracked hourly). Revisit after 30 days of data.
MIN_PLAYERS_DAY7 = _int("MIN_PLAYERS_DAY7", 0)

DB_SIZE_ALERT_MB = _int("DB_SIZE_ALERT_MB", 400)
RAW_SNAPSHOT_DAYS = _int("RAW_SNAPSHOT_DAYS", 14)
# Chart/search positions of games we do not track are only kept this long.
UNTRACKED_POSITIONS_DAYS = _int("UNTRACKED_POSITIONS_DAYS", 8)  # 8 so "rank 7 days ago" works

# Tracked games keep every chart position that long too; after that, one per chart per day (the best rank).
# Search positions aren't shown anywhere: kept a few days for troubleshooting only.
SEARCH_POSITIONS_DAYS = _int("SEARCH_POSITIONS_DAYS", 3)
# Badges and game passes: every day for this long, then one day a week (Mondays). Each game's
# latest day always stays (the dashboard shows it).
DAILY_STATS_DAYS = _int("DAILY_STATS_DAYS", 14)

SEARCH_TOP_N = _int("SEARCH_TOP_N", 50)
# Each discover run searches 1/N of the keywords (stalest first), so every keyword is
# searched (and its ranks stored) every N runs. 6 = every 6 hours in the free phase,
# which keeps the hourly GitHub job short. Set 1 on the VPS to search all every run.
SEARCH_ROTATION_RUNS = _int("SEARCH_ROTATION_RUNS", 6)
# Hard cap on time spent searching per discover run, so search can never hold up a run.
SEARCH_TIME_BUDGET_S = _int("SEARCH_TIME_BUDGET_S", 90)
CHART_TOP_N = _int("CHART_TOP_N", 100)

BADGE_CALLS_PER_MIN = _int("BADGE_CALLS_PER_MIN", 60)
# The servers endpoint allows only ~6 calls/min per IP (measured 2026-11-26), so each
# enrich_6h run checks the N games with the most players. 0 = no cap (use on the VPS).
SERVERS_PER_MIN = _int("SERVERS_PER_MIN", 5)
SERVERS_MAX_PER_RUN = _int("SERVERS_MAX_PER_RUN", 15)
# The groups endpoint allows 7 calls/min (measured 2026-12-15). Each hourly run refreshes N groups
# in one go: never-checked first, then oldest.
GROUPS_MAX_PER_RUN = _int("GROUPS_MAX_PER_RUN", 7)
# Studio track record: each creator's public games are re-checked weekly, N creators per daily run.
# A "hit" is a game with at least HIT_VISITS visits (Roblox keeps no CCU history for old games).
CREATORS_MAX_PER_RUN = _int("CREATORS_MAX_PER_RUN", 80)
CREATOR_RECHECK_DAYS = _int("CREATOR_RECHECK_DAYS", 7)
HIT_VISITS = _int("HIT_VISITS", 1_000_000)
# Formats: a word/phrase shared by at least this many tracked games becomes a format.
MIN_FORMAT_GAMES = _int("MIN_FORMAT_GAMES", 3)
ENDPOINT_FAIL_ALERT_RUNS = _int("ENDPOINT_FAIL_ALERT_RUNS", 3)

USER_AGENT = os.environ.get(
    "TRACKER_USER_AGENT",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0 Safari/537.36",
)

BATCH_SIZE = 50  # real limit for games / votes endpoints (docs say 100)
