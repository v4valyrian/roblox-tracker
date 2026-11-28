"""Daily summary of every game on Roblox's charts (old games too), for the Categories page.

chart_positions has one row per game per chart per hourly pull, and rows for games we don't
track are pruned after 8 days. chart_daily keeps one row per game per day for 90 days: average
and peak CCU, best rank, which charts it was on, likes. Built hourly (today and yesterday) and
fully by the nightly maintain job.
"""
from __future__ import annotations

import psycopg

KEEP_DAYS = 90

ROLLUP_SQL = """
with pos as (
    select universe_id, ts, (ts at time zone 'UTC')::date as day,
           coalesce(sort_name, sort_id) as sort, rank, player_count, up_votes, down_votes
    from chart_positions
    where ts >= (date_trunc('day', now() at time zone 'UTC') - make_interval(days => %(days)s)) at time zone 'UTC'
),
per_pull as (   -- the same game appears on several charts in one pull: one CCU per pull
    select universe_id, day, ts, max(player_count) as ccu, min(rank) as best_rank,
           max(up_votes) as up_votes, max(down_votes) as down_votes
    from pos group by universe_id, day, ts
),
best as (
    select distinct on (universe_id, day) universe_id, day, sort as best_sort
    from pos order by universe_id, day, rank, sort
),
sorts as (
    select universe_id, day, array_agg(distinct sort order by sort) as sorts from pos group by universe_id, day
)
insert into chart_daily (universe_id, day, avg_ccu, peak_ccu, best_rank, best_sort, sorts, up_votes, down_votes, samples)
select p.universe_id, p.day, round(avg(p.ccu)), max(p.ccu), min(p.best_rank), b.best_sort, s.sorts,
       (array_agg(p.up_votes order by p.ts desc))[1], (array_agg(p.down_votes order by p.ts desc))[1], count(*)
from per_pull p
join best b using (universe_id, day)
join sorts s using (universe_id, day)
group by p.universe_id, p.day, b.best_sort, s.sorts
on conflict (universe_id, day) do update set
    avg_ccu = excluded.avg_ccu, peak_ccu = excluded.peak_ccu, best_rank = excluded.best_rank,
    best_sort = excluded.best_sort, sorts = excluded.sorts, up_votes = excluded.up_votes,
    down_votes = excluded.down_votes, samples = excluded.samples
"""


def rollup(conn: psycopg.Connection, days: int = 1) -> int:
    """Rebuild chart_daily for today and the previous `days` days (whatever chart_positions still has)."""
    with conn.cursor() as cur:
        cur.execute(ROLLUP_SQL, {"days": days})
        n = cur.rowcount
        cur.execute("delete from chart_daily where day < current_date - %s", (KEEP_DAYS,))
    conn.commit()
    return n
