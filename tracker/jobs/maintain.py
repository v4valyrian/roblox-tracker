"""maintain (nightly): rollups, aging out, space saver, metrics refresh, DB size check, run_log prune."""
from __future__ import annotations

import psycopg

from .. import alerts, chart_daily, config, formats
from ..db import refresh_metrics
from ..runlog import JobRun

ROLLUP_SQL = """
insert into snapshots_daily (universe_id, day, avg_playing, peak_playing, visits_end, favorites_end,
                             up_votes_end, down_votes_end, samples)
select universe_id,
       (ts at time zone 'UTC')::date,
       round(avg(playing), 2),
       max(playing),
       (array_agg(visits     order by ts desc) filter (where visits     is not null))[1],
       (array_agg(favorites  order by ts desc) filter (where favorites  is not null))[1],
       (array_agg(up_votes   order by ts desc) filter (where up_votes   is not null))[1],
       (array_agg(down_votes order by ts desc) filter (where down_votes is not null))[1],
       count(*)
from snapshots
where ts < date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'   -- completed UTC days only
group by 1, 2
on conflict (universe_id, day) do update set
    avg_playing = excluded.avg_playing, peak_playing = excluded.peak_playing,
    visits_end = excluded.visits_end, favorites_end = excluded.favorites_end,
    up_votes_end = excluded.up_votes_end, down_votes_end = excluded.down_votes_end,
    samples = excluded.samples
"""

# A tracked game's older chart history: the best rank per chart per day. The very first pull stays
# whole ("rank when first seen" on Top & Trending).
THIN_CHARTS_SQL = """
delete from chart_positions p
using (select ctid, ts, row_number() over (partition by universe_id, sort_id, (ts at time zone 'UTC')::date
                                           order by rank, ts) as rn
       from chart_positions where ts < now() - make_interval(days => %s)) x
where p.ctid = x.ctid and x.rn > 1 and x.ts > (select min(ts) from chart_positions)
"""


def prune(cur: psycopg.Cursor, job: JobRun) -> None:
    """Deletes history nothing reads any more. The caller commits."""
    cur.execute(
        """delete from chart_positions p where p.ts < now() - make_interval(days => %s)
           and not exists (select 1 from games g where g.universe_id = p.universe_id)""",
        (config.UNTRACKED_POSITIONS_DAYS,),
    )
    job.note(f"pruned {cur.rowcount} old chart_positions rows of untracked games")
    cur.execute(THIN_CHARTS_SQL, (config.UNTRACKED_POSITIONS_DAYS,))
    job.note(f"thinned {cur.rowcount} old chart_positions rows of tracked games (best rank per day kept)")
    cur.execute("delete from search_positions where ts < now() - make_interval(days => %s)",
                (config.SEARCH_POSITIONS_DAYS,))
    job.note(f"pruned {cur.rowcount} search_positions rows older than {config.SEARCH_POSITIONS_DAYS} days")
    for table in ("badge_stats", "game_passes"):
        cur.execute(
            f"""delete from {table} t
                using (select universe_id, max(day) as last_day from {table} group by 1) l
                where l.universe_id = t.universe_id and t.day < l.last_day
                  and t.day < current_date - %s and extract(isodow from t.day) <> 1""",
            (config.DAILY_STATS_DAYS,),
        )
        job.note(f"thinned {cur.rowcount} old {table} rows (weekly after {config.DAILY_STATS_DAYS} days)")


def run(conn: psycopg.Connection) -> None:
    with JobRun(conn, "maintain", None) as job, conn.cursor() as cur:
        # 1. roll up every completed day still in raw snapshots, then drop raw rows older than N days
        cur.execute(ROLLUP_SQL)
        job.note(f"rollup: {cur.rowcount} game-days upserted")
        cur.execute(
            "delete from snapshots where ts < (date_trunc('day', now() at time zone 'UTC') "
            "- make_interval(days => %s)) at time zone 'UTC'",
            (config.RAW_SNAPSHOT_DAYS,),
        )
        job.note(f"deleted {cur.rowcount} raw snapshots older than {config.RAW_SNAPSHOT_DAYS} days")
        conn.commit()

        # 2. keep or drop: past N days old a game stays only while it's still rising.
        #    Pinned games are never dropped; history always stays; a dropped game comes back
        #    if it shows up on Up-and-Coming again (discover).
        cur.execute(
            f"""update games g set status = 'aged_out'
                where g.status in ('active', 'paused')
                  and g.created_at < now() - make_interval(days => %s)
                  and greatest(g.first_seen_at, coalesce(g.reactivated_at, g.first_seen_at))
                      < now() - make_interval(days => %s)
                  and not exists (select 1 from v_game_metrics m
                                  where m.universe_id = g.universe_id and m.growth_7d_pct >= %s)
                  and not exists (select 1 from chart_positions cp
                                  where cp.universe_id = g.universe_id and cp.ts > now() - interval '24 hours'
                                    and {config.MOMENTUM_SORTS_SQL})""",
            (config.TRACK_MAX_AGE_DAYS, config.NEW_GAME_GRACE_DAYS, config.KEEP_GROWTH_PCT),
        )
        job.note(f"{cur.rowcount} games dropped (over {config.TRACK_MAX_AGE_DAYS} days old, under "
                 f"+{config.KEEP_GROWTH_PCT}% 7-day growth and not on a momentum chart)")

        # 3. space saver (off while MIN_PLAYERS_DAY7 = 0)
        if config.MIN_PLAYERS_DAY7 > 0:
            cur.execute(
                """update games g set status = 'paused'
                   where g.status = 'active' and g.created_at < now() - interval '7 days'
                     and coalesce((select max(playing) from snapshots s where s.universe_id = g.universe_id), 0) < %s
                     and coalesce((select max(peak_playing) from snapshots_daily d where d.universe_id = g.universe_id), 0) < %s""",
                (config.MIN_PLAYERS_DAY7, config.MIN_PLAYERS_DAY7),
            )
            job.note(f"space saver: {cur.rowcount} games paused (never reached {config.MIN_PLAYERS_DAY7} players)")

        # 4. keep the database small
        prune(cur, job)
        conn.commit()

        # 5. prune run_log
        cur.execute("delete from run_log where started_at < now() - interval '30 days'")
        conn.commit()

        # 5a. daily chart summary for every day chart_positions still holds in full (Categories page);
        #     the oldest day is partly pruned, and summing it up again would overwrite the good numbers
        job.note(f"chart_daily: {chart_daily.rollup(conn, days=config.UNTRACKED_POSITIONS_DAYS - 1)} game-days upserted")

        # 5b. formats (also refreshed hourly) and the daily "new games" notification
        res = formats.detect(conn)
        job.note(f"formats: {res['formats']} detected")
        cur.execute(
            """select count(*), count(*) filter (where discovered_via = 'late_bloomer'),
                      string_agg(name, ', ' order by first_seen_at desc) filter (where discovered_via <> 'late_bloomer')
               from games where first_seen_at > now() - interval '24 hours'"""
        )
        n_new, n_late, names = cur.fetchone()
        if n_new:
            alerts.fire(conn, "new_games",
                        (names or "")[:400] + (" …" if names and len(names) > 400 else ""),
                        title=f"{n_new} new games found in the last 24 hours"
                              + (f" ({n_late} late bloomers)" if n_late else ""))

        # 6. refresh metrics
        refresh_metrics(conn)
        job.note("v_game_metrics refreshed")

        # 7. database size check
        cur.execute("select pg_database_size(current_database())")
        size_mb = cur.fetchone()[0] / 1024 / 1024
        job.note(f"database size: {size_mb:.1f} MB")
        if size_mb >= config.DB_SIZE_ALERT_MB:
            cur.execute("select 1 from alerts where rule = 'db_size' and ts > now() - interval '20 hours'")
            if not cur.fetchone():
                alerts.fire(conn, "db_size",
                            f"Database is {size_mb:.0f} MB (warning at {config.DB_SIZE_ALERT_MB} MB, "
                            "Supabase free limit 500 MB). Time to move to the VPS.",
                            title="Tracker: database almost full")
        conn.commit()
