"""enrich_6h: icon and thumbnail changes (and current URLs for the dashboard). Writes changes only.

Server stats were dropped (2026-11-28): Roblox allows only ~6 server calls a minute, and server
counts don't help spot trends. The server_stats table keeps its history.
"""
from __future__ import annotations

import re
from datetime import datetime

import psycopg

from ..http import RobloxClient
from ..roblox import api
from ..runlog import JobRun

_CACHE_PREFIX = re.compile(r"/\d+DAY-")


def _icon_key(url: str | None) -> str | None:
    """Icon URLs carry a cache-lifetime prefix (e.g. 180DAY-) that is not part of the image."""
    return _CACHE_PREFIX.sub("/", url) if url else None


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime) -> None:
    with JobRun(conn, "enrich_6h", client) as job:
        with conn.cursor() as cur:
            cur.execute(
                "select universe_id, icon_url, thumbnail_ids from games where status in ('active', 'pinned')"
            )
            games = cur.fetchall()
        if not games:
            job.note("no games yet")
            return
        ids = [g[0] for g in games]

        icons = api.get_icons(client, ids)
        thumbs = api.get_thumbnails(client, ids)
        changes, updates = [], []
        for uid, old_icon, old_thumb_ids in games:
            new_icon = icons.get(uid)
            t = thumbs.get(uid)
            new_thumb_ids = ",".join(str(x.get("targetId")) for x in t) if t else None
            if new_icon and old_icon and _icon_key(new_icon) != _icon_key(old_icon):
                changes.append((uid, ts, "icon", old_icon, new_icon))
            if new_thumb_ids and old_thumb_ids and new_thumb_ids != old_thumb_ids:
                changes.append((uid, ts, "thumbnail", old_thumb_ids, new_thumb_ids))
            updates.append((new_icon, t[0]["imageUrl"] if t else None, new_thumb_ids, ts, uid))
        job.note(f"icons {len(icons)}, thumbnails {len(thumbs)}, {len(changes)} creative changes")

        with conn.cursor() as cur:
            if changes:
                cur.executemany(
                    "insert into game_changes (universe_id, ts, field, old_value, new_value) "
                    "values (%s, %s, %s, %s, %s)", changes)
            cur.executemany(
                "update games set icon_url = coalesce(%s, icon_url), thumbnail_url = coalesce(%s, thumbnail_url), "
                "thumbnail_ids = coalesce(%s, thumbnail_ids), enriched_6h_at = %s where universe_id = %s",
                updates)
        conn.commit()

        # icons for chart games we don't track, for the Top & Trending page
        with conn.cursor() as cur:
            cur.execute(
                """select distinct cp.universe_id from chart_positions cp
                   where cp.ts = (select max(ts) from chart_positions)
                     and not exists (select 1 from games g where g.universe_id = cp.universe_id
                                     and g.status in ('active', 'pinned'))"""
            )
            chart_only = [r[0] for r in cur.fetchall()]
        chart_icons = api.get_icons(client, chart_only) if chart_only else {}
        with conn.cursor() as cur:
            cur.executemany("update known_universes set icon_url = %s where universe_id = %s",
                            [(url, uid) for uid, url in chart_icons.items()])
        conn.commit()
        job.note(f"icons for {len(chart_icons)}/{len(chart_only)} untracked chart games")
