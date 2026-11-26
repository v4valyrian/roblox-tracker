"""enrich_6h: servers (page 1), icon and thumbnail changes. Writes changes only."""
from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import psycopg

from .. import config
from ..http import RobloxClient, RobloxError
from ..roblox import api
from ..runlog import JobRun

_CACHE_PREFIX = re.compile(r"/\d+DAY-")


def _icon_key(url: str | None) -> str | None:
    """Icon URLs carry a cache-lifetime prefix (e.g. 180DAY-) that is not part of the image."""
    return _CACHE_PREFIX.sub("/", url) if url else None


def _server_stats(client: RobloxClient, uid: int, place_id: int, ts: datetime):
    servers, more = api.get_servers_page1(client, place_id)
    fills = [s["playing"] / s["maxPlayers"] for s in servers
             if s.get("maxPlayers") and s.get("playing") is not None]
    avg_fill = round(100 * sum(fills) / len(fills), 2) if fills else None
    return (uid, ts, len(servers), more, avg_fill)


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime) -> None:
    with JobRun(conn, "enrich_6h", client) as job:
        with conn.cursor() as cur:
            cur.execute(
                """select g.universe_id, g.root_place_id, g.icon_url, g.thumbnail_ids,
                          (select s.playing from snapshots s where s.universe_id = g.universe_id
                           order by s.ts desc limit 1) as playing
                   from games g where g.status in ('active', 'pinned')"""
            )
            games = cur.fetchall()
        if not games:
            job.note("no games yet")
            return
        ids = [g[0] for g in games]

        icons = api.get_icons(client, ids)
        thumbs = api.get_thumbnails(client, ids)
        changes, updates = [], []
        for uid, _place, old_icon, old_thumb_ids, _playing in games:
            new_icon = icons.get(uid)
            t = thumbs.get(uid)
            new_thumb_ids = ",".join(str(x.get("targetId")) for x in t) if t else None
            if new_icon and old_icon and _icon_key(new_icon) != _icon_key(old_icon):
                changes.append((uid, ts, "icon", old_icon, new_icon))
            if new_thumb_ids and old_thumb_ids and new_thumb_ids != old_thumb_ids:
                changes.append((uid, ts, "thumbnail", old_thumb_ids, new_thumb_ids))
            updates.append((new_icon, t[0]["imageUrl"] if t else None, new_thumb_ids, ts, uid))
        job.note(f"icons {len(icons)}, thumbnails {len(thumbs)}, {len(changes)} creative changes")

        # servers: ~6 calls/min allowed, so only the busiest games; empty games need no call
        server_rows = [(uid, ts, 0, False, None) for uid, _p, _i, _t, playing in games if playing == 0]
        busy = sorted((g for g in games if g[1] and g[4]), key=lambda g: g[4], reverse=True)
        if config.SERVERS_MAX_PER_RUN > 0:
            busy = busy[: config.SERVERS_MAX_PER_RUN]
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = {pool.submit(_server_stats, client, uid, place, ts): uid for uid, place, *_ in busy}
            for fut, uid in futures.items():
                try:
                    server_rows.append(fut.result())
                except RobloxError:
                    pass  # already logged by the client
                except Exception as exc:
                    job.error(f"servers {uid}: {exc}")
        job.note(f"servers: checked {len(busy)} busiest games, {len(server_rows)} rows "
                 f"(incl. games with 0 players)")

        with conn.cursor() as cur:
            if changes:
                cur.executemany(
                    "insert into game_changes (universe_id, ts, field, old_value, new_value) "
                    "values (%s, %s, %s, %s, %s)", changes)
            cur.executemany(
                "update games set icon_url = coalesce(%s, icon_url), thumbnail_url = coalesce(%s, thumbnail_url), "
                "thumbnail_ids = coalesce(%s, thumbnail_ids), enriched_6h_at = %s where universe_id = %s",
                updates)
            if server_rows:
                cur.executemany(
                    "insert into server_stats (universe_id, ts, server_count, server_count_capped, avg_fill_pct) "
                    "values (%s, %s, %s, %s, %s) on conflict do nothing", server_rows)
        conn.commit()
