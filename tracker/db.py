"""Postgres connection and shared helpers."""
from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg

from . import config

log = logging.getLogger("tracker.db")


def connect() -> psycopg.Connection:
    if not config.DATABASE_URL:
        raise SystemExit("DATABASE_URL is not set (put it in .env or the environment).")
    # prepare_threshold=None: no server-side prepared statements, so Supabase's poolers work.
    conn = psycopg.connect(config.DATABASE_URL, prepare_threshold=None, connect_timeout=20)
    with conn.cursor() as cur:
        cur.execute("set time zone 'UTC'")
    conn.commit()
    return conn


def apply_sql_file(conn: psycopg.Connection, path: Path) -> None:
    sql = path.read_text(encoding="utf-8")
    with conn.cursor() as cur:
        cur.execute(sql)
    conn.commit()


def refresh_metrics(conn: psycopg.Connection) -> None:
    """Refresh v_game_metrics without blocking dashboard reads."""
    conn.commit()
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            cur.execute("refresh materialized view concurrently v_game_metrics")
    finally:
        conn.autocommit = False


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


_FRACTION = re.compile(r"\.(\d+)")


def parse_ts(value: Any) -> datetime | None:
    """Parse Roblox ISO timestamps like 2026-11-26T03:10:29.83Z (any number of fraction digits)."""
    if not value or not isinstance(value, str):
        return None
    s = value.strip().replace("Z", "+00:00")
    s = _FRACTION.sub(lambda m: "." + m.group(1)[:6].ljust(6, "0"), s, count=1)
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def game_static_fields(g: dict[str, Any]) -> dict[str, Any]:
    """Map a games.roblox.com/v1/games item to `games` columns."""
    creator = g.get("creator") or {}
    return {
        "universe_id": int(g["id"]),
        "root_place_id": g.get("rootPlaceId"),
        "name": g.get("name"),
        "description": g.get("description"),
        "creator_id": creator.get("id"),
        "creator_type": creator.get("type"),
        "creator_name": creator.get("name"),
        "creator_verified": creator.get("hasVerifiedBadge"),
        # `genre` is always "All" now; genre_l1/l2 hold the real genre
        "genre": g.get("genre_l1") or (g.get("genre") if g.get("genre") != "All" else None),
        "genre_l2": g.get("genre_l2"),
        "max_players": g.get("maxPlayers"),
        "price": g.get("price"),
        "created_at": parse_ts(g.get("created")),
        "last_updated_at": parse_ts(g.get("updated")),
    }


STATIC_COLUMNS = [
    "root_place_id", "name", "description", "creator_id", "creator_type", "creator_name",
    "creator_verified", "genre", "genre_l2", "max_players", "price", "created_at", "last_updated_at",
]
