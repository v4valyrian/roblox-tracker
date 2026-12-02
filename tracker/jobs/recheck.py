"""recheck (weekly, from the daily workflow): look at every dropped (aged out) game once and bring
back the ones that are clearly growing again, so a slow starter that takes off after day 60 isn't
missed when it never reaches a chart. Cheap: Roblox answers for 50 games per call.

A game comes back when its players right now are at least COMEBACK_GROWTH_PCT above the average
of its last 7 tracked days, and at least COMEBACK_MIN_PLAYERS. A short spike that fades between
two weekly checks is not caught, on purpose: it wasn't the game picking up.
"""
from __future__ import annotations

from datetime import datetime

import psycopg

from .. import alerts, config
from ..http import RobloxClient
from ..roblox import api
from ..runlog import JobRun

JOB = "recheck"

BASELINE_SQL = """
select g.universe_id, g.name,
       (select avg(d.avg_playing) from (
            select avg_playing from snapshots_daily d
            where d.universe_id = g.universe_id and d.avg_playing is not null
            order by d.day desc limit 7) d) as baseline
from games g
where g.status = 'aged_out'
"""


def due(conn: psycopg.Connection) -> bool:
    """True when no re-check has finished in the last RECHECK_EVERY_DAYS (12 h slack for timing)."""
    with conn.cursor() as cur:
        cur.execute(
            "select 1 from run_log where job = %s and status in ('ok', 'partial') "
            "and started_at > now() - make_interval(days => %s) + interval '12 hours' limit 1",
            (JOB, config.RECHECK_EVERY_DAYS),
        )
        return cur.fetchone() is None


def comeback(now: int | None, baseline: float | None) -> bool:
    if now is None or now < config.COMEBACK_MIN_PLAYERS:
        return False
    if not baseline:  # no history to compare with: the player floor alone decides
        return True
    return now >= float(baseline) * (1 + config.COMEBACK_GROWTH_PCT / 100)


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime) -> None:
    with JobRun(conn, JOB, client) as job:
        with conn.cursor() as cur:
            cur.execute(BASELINE_SQL)
            rows = cur.fetchall()
        job.note(f"{len(rows)} dropped games to re-check")
        if not rows:
            return

        stats = api.get_games(client, [r[0] for r in rows])
        job.note(f"{len(stats)} answered")
        back = []
        for uid, name, baseline in rows:
            g = stats.get(uid)
            now = g.get("playing") if g else None
            if comeback(now, baseline):
                back.append((uid, g.get("name") or name, now, baseline))

        if back:
            with conn.cursor() as cur:
                cur.execute(
                    "update games set status = 'active', reactivated_at = %s "
                    "where status = 'aged_out' and universe_id = any(%s)",
                    (ts, [b[0] for b in back]),
                )
            conn.commit()
            lines = [f"{n or uid} ({uid}): {now} players, was {float(b or 0):.0f}" for uid, n, now, b in back]
            job.note(f"{len(back)} dropped games back to active (growing again): " + "; ".join(lines[:30]))
            alerts.fire(
                conn, "late_bloomers",
                ", ".join(f"{n or uid} ({now} players, was {float(b or 0):.0f})" for uid, n, now, b in back[:10])
                + (f" and {len(back) - 10} more" if len(back) > 10 else "")
                + ": growing again after being dropped, tracked again.",
                title=f"{len(back)} dropped game{'s are' if len(back) > 1 else ' is'} growing again",
            )
        else:
            job.note("none growing again")
