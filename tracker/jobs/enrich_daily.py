"""enrich_daily: badges (throttled to 60/min), game passes, studio group size."""
from __future__ import annotations

from datetime import datetime

import psycopg

from .. import config
from ..db import parse_ts
from ..http import RobloxClient, RobloxError
from ..roblox import api, gamepasses
from ..runlog import JobRun, record_endpoint_health

COMMIT_EVERY = 50


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime) -> None:
    day = ts.date()
    with JobRun(conn, "enrich_daily", client) as job:
        with conn.cursor() as cur:
            # skip games already done today, so a re-run continues where it stopped
            cur.execute(
                "select universe_id from games where status in ('active', 'pinned') "
                "and (enriched_daily_at is null or enriched_daily_at::date < %s) order by universe_id",
                (day,),
            )
            ids = [r[0] for r in cur.fetchall()]
        job.note(f"{len(ids)} games to enrich")

        badge_games = pass_games = 0
        pass_ok = pass_fail = 0
        pass_err = ""
        for i, uid in enumerate(ids, 1):
            badge_rows, pass_rows = [], []
            try:
                for b in api.get_badges(client, uid):
                    st = b.get("statistics") or {}
                    badge_rows.append((uid, b["id"], day, b.get("displayName") or b.get("name"),
                                       parse_ts(b.get("created")), st.get("awardedCount"),
                                       st.get("pastDayAwardedCount"), st.get("winRatePercentage")))
                badge_games += 1
            except RobloxError:
                pass
            except Exception as exc:
                job.error(f"badges {uid}: {exc}")
            try:
                for p in gamepasses.get_game_passes(client, uid):
                    pass_rows.append((uid, p["id"], day, p.get("displayName") or p.get("name"),
                                      p.get("price"), p.get("isForSale")))
                pass_games += 1
                pass_ok += 1
            except (RobloxError, ValueError) as exc:
                pass_fail += 1
                pass_err = str(exc)
            except Exception as exc:
                pass_fail += 1
                job.error(f"game passes {uid}: {exc}")

            with conn.cursor() as cur:
                if badge_rows:
                    cur.executemany(
                        """insert into badge_stats (universe_id, badge_id, day, name, badge_created,
                               awarded_count, past_day_awarded, win_rate_pct)
                           values (%s, %s, %s, %s, %s, %s, %s, %s)
                           on conflict (universe_id, badge_id, day) do update set
                               name = excluded.name, awarded_count = excluded.awarded_count,
                               past_day_awarded = excluded.past_day_awarded, win_rate_pct = excluded.win_rate_pct""",
                        badge_rows)
                if pass_rows:
                    cur.executemany(
                        """insert into game_passes (universe_id, pass_id, day, name, price, for_sale)
                           values (%s, %s, %s, %s, %s, %s)
                           on conflict (universe_id, pass_id, day) do update set
                               name = excluded.name, price = excluded.price, for_sale = excluded.for_sale""",
                        pass_rows)
                cur.execute("update games set enriched_daily_at = %s where universe_id = %s", (ts, uid))
            if i % COMMIT_EVERY == 0:
                conn.commit()
        conn.commit()
        if ids:
            record_endpoint_health(conn, gamepasses.ENDPOINT, pass_ok > 0 or pass_fail == 0, pass_err)
        job.note(f"badges for {badge_games}/{len(ids)} games, passes for {pass_games}/{len(ids)}")

        # studio group size: a few groups per run (endpoint is very strict), stalest first
        with conn.cursor() as cur:
            cur.execute(
                """select creator_id from games
                   where creator_type = 'Group' and creator_id is not null and status in ('active', 'pinned')
                   group by creator_id
                   order by min(group_checked_at) nulls first, creator_id
                   limit %s""",
                (config.GROUPS_MAX_PER_RUN,),
            )
            groups = [r[0] for r in cur.fetchall()]
        sizes = []
        for gid in groups:
            try:
                count = api.get_group_member_count(client, gid)
            except RobloxError:
                continue
            if count is not None:
                sizes.append((count, ts, gid))
        with conn.cursor() as cur:
            cur.executemany("update games set group_member_count = %s, group_checked_at = %s "
                            "where creator_type = 'Group' and creator_id = %s", sizes)
        conn.commit()
        job.note(f"group sizes for {len(sizes)}/{len(groups)} groups this run")
