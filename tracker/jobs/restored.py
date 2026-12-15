"""restored (every 6 hours, from the enrich-6h workflow): bring back games Roblox took down and
later put back up. Moderation takedowns are often reversed within days, and a restored game is
easy to miss: discovery never looks up a game it already knows. Cheap: 50 games per call.
"""
from __future__ import annotations

from datetime import datetime

import psycopg

from .. import alerts
from ..http import RobloxClient
from ..roblox import api
from ..runlog import JobRun

JOB = "restored"


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime) -> None:
    with JobRun(conn, JOB, client) as job:
        with conn.cursor() as cur:
            cur.execute("select universe_id, name from games where status = 'removed'")
            names = dict(cur.fetchall())
        job.note(f"{len(names)} taken-down games to check")
        if not names:
            return

        # batched lookups silently leave out games that are still down
        stats = api.get_games(client, names)
        if not stats:
            job.note("none are back")
            return
        with conn.cursor() as cur:
            # reactivated_at restarts the grace period, so an older game isn't dropped again tonight
            cur.execute(
                "update games set status = 'active', removed_at = null, reactivated_at = %s "
                "where status = 'removed' and universe_id = any(%s)",
                (ts, list(stats)),
            )
        conn.commit()
        back = sorted(((g.get("playing") or 0, g.get("name") or names.get(uid) or str(uid))
                       for uid, g in stats.items()), reverse=True)
        text = ", ".join(f"{name} ({playing:,} players)" for playing, name in back[:10])
        more = f" and {len(back) - 10} more" if len(back) > 10 else ""
        job.note(f"{len(back)} games back to active: {text}{more}")
        alerts.fire(conn, "game_restored", f"{text}{more}: back on Roblox after a takedown, tracked again.",
                    title=f"{len(back)} taken-down game{'s are' if len(back) > 1 else ' is'} back")
