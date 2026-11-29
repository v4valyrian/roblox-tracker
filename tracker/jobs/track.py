"""track: core stats + votes for every active/pinned game; write snapshots and detect changes."""
from __future__ import annotations

from datetime import datetime

import psycopg

from .. import alerts
from ..db import STATIC_COLUMNS, game_static_fields
from ..http import RobloxClient, RobloxError
from ..roblox import api
from ..runlog import JobRun


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime, only_new: bool = False) -> None:
    """only_new: snapshot just the games that have no snapshot yet (right after discover)."""
    with JobRun(conn, "track_new" if only_new else "track", client) as job:
        with conn.cursor() as cur:
            cur.execute(
                "select g.universe_id, g.name, g.description, g.last_updated_at from games g "
                "where g.status in ('active', 'pinned')"
                + (" and not exists (select 1 from snapshots s where s.universe_id = g.universe_id)"
                   if only_new else "")
            )
            prev = {r[0]: r[1:] for r in cur.fetchall()}
        ids = list(prev)
        if not ids:
            job.note("no new games to snapshot" if only_new else "no games to track yet")
            return

        stats = api.get_games(client, ids)
        votes = api.get_votes(client, ids)

        snapshots, changes, updates = [], [], []
        missing = []
        for uid in ids:
            g = stats.get(uid)
            if not g:
                missing.append(uid)
                continue
            try:
                up, down = votes.get(uid, (None, None))
                snapshots.append((uid, ts, g.get("playing"), g.get("visits"), g.get("favoritedCount"), up, down))
                f = game_static_fields(g)
                old_name, old_desc, old_updated = prev[uid]
                if f["last_updated_at"] and old_updated and f["last_updated_at"] != old_updated:
                    changes.append((uid, ts, "updated", _iso(old_updated), _iso(f["last_updated_at"])))
                if f["name"] and old_name and f["name"] != old_name:
                    changes.append((uid, ts, "name", old_name, f["name"]))
                # description comes free with the hourly call, so changes are caught here too
                if f["description"] is not None and old_desc is not None and f["description"] != old_desc:
                    changes.append((uid, ts, "description", old_desc, f["description"]))
                updates.append([f[c] for c in STATIC_COLUMNS] + [uid])
            except Exception as exc:  # one bad game never stops the batch
                job.error(f"game {uid}: {exc}")

        with conn.cursor() as cur:
            cur.executemany(
                "insert into snapshots (universe_id, ts, playing, visits, favorites, up_votes, down_votes) "
                "values (%s, %s, %s, %s, %s, %s, %s) on conflict do nothing",
                snapshots,
            )
            if changes:
                cur.executemany(
                    "insert into game_changes (universe_id, ts, field, old_value, new_value) "
                    "values (%s, %s, %s, %s, %s)",
                    changes,
                )
            if updates:
                # static info refresh rides along: keep games current (name, genre, creator, ...)
                sets = ", ".join(f"{c} = coalesce(%s, {c})" for c in STATIC_COLUMNS)
                cur.executemany(f"update games set {sets} where universe_id = %s", updates)
            # launch speed: the first time a game is seen at 1,000+ CCU. "Upper" = it was already
            # past 1,000 the first time we ever saw it, so the real day is at most this one.
            cur.execute(
                """update games g
                      set first_1k_at = %(ts)s,
                          first_1k_upper = not exists (select 1 from snapshots s2
                                                       where s2.universe_id = g.universe_id
                                                         and s2.ts < %(ts)s and s2.playing < 1000)
                    where g.first_1k_at is null
                      and exists (select 1 from snapshots s where s.universe_id = g.universe_id
                                  and s.ts = %(ts)s and s.playing >= 1000)""",
                {"ts": ts},
            )
        conn.commit()

        job.note(f"{len(snapshots)}/{len(ids)} games snapshotted, {len(votes)} with votes, "
                 f"{len(changes)} changes")
        if missing:
            job.note(f"{len(missing)} games not returned by Roblox: " + ", ".join(map(str, missing[:20])))
            _mark_removed(conn, client, ts, missing, job)


def _mark_removed(conn: psycopg.Connection, client: RobloxClient, ts: datetime, missing: list[int], job: JobRun) -> None:
    """A game missing from the batch is checked on its own: if Roblox took it down, mark it removed
    (it leaves the dashboard tables) and say so in the inbox."""
    removed = []
    for uid in missing[:20]:
        try:
            if api.is_removed(client, uid):
                removed.append(uid)
        except RobloxError:
            continue  # couldn't check now; tried again next run
    if not removed:
        return
    with conn.cursor() as cur:
        cur.execute(
            "update games set status = 'removed', removed_at = %s where universe_id = any(%s) returning name, universe_id",
            (ts, removed),
        )
        names = cur.fetchall()
    conn.commit()
    job.note(f"{len(names)} games taken down by Roblox: " + ", ".join(n for n, _ in names))
    for name, uid in names:
        alerts.fire(conn, "game_removed", "Roblox took it down (content restricted). Its history is kept.",
                    universe_id=uid, title=f"“{name}” was taken down by Roblox")
