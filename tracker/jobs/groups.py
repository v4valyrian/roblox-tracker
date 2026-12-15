"""groups (every hour): studio group sizes, a few per run.

Roblox allows 7 group lookups a minute per address (measured 2026-12-15), so each hourly run does
GROUPS_MAX_PER_RUN of them in one go, without waiting: never-checked groups first, then stalest.
"""
from __future__ import annotations

from datetime import datetime

import psycopg

from .. import config
from ..http import RobloxClient, RobloxError
from ..roblox import api
from ..runlog import JobRun

JOB = "groups"


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime) -> None:
    with JobRun(conn, JOB, client) as job:
        with conn.cursor() as cur:
            cur.execute(
                """select creator_id from games
                   where creator_type = 'Group' and creator_id is not null and status in ('active', 'pinned')
                   group by creator_id
                   order by bool_or(group_checked_at is null) desc, min(group_checked_at), max(first_seen_at) desc
                   limit %s""",
                (config.GROUPS_MAX_PER_RUN,),
            )
            groups = [r[0] for r in cur.fetchall()]
        done = 0
        for gid in groups:
            try:
                count = api.get_group_member_count(client, gid)
            except RobloxError as exc:
                if exc.status == 429:
                    break  # this address is used up for now: the next run carries on
                count = None
            with conn.cursor() as cur:
                # a group that can't be read (e.g. deleted) is marked checked too, so it goes to the
                # back of the queue instead of blocking it
                cur.execute(
                    "update games set group_member_count = coalesce(%s, group_member_count), group_checked_at = %s "
                    "where creator_type = 'Group' and creator_id = %s", (count, ts, gid))
            conn.commit()
            done += count is not None
        job.note(f"group sizes for {done}/{len(groups)} groups this run")
