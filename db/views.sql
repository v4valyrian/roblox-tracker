-- Calculated metrics: one row per active or pinned game.
-- Materialized so the dashboard reads one fast table; refreshed after every
-- track run and by the nightly maintain job. Recreated by:  python -m tracker init-db
--
-- Windows use the snapshot closest to the target time. Growth needs history:
-- growth_24h needs ~27h of data, growth_7d needs ~8 days. `low_data` is true for
-- games tracked under 24h (grey them out, growth is unreliable).

drop materialized view if exists v_game_metrics;

create materialized view v_game_metrics as
with g as (
    select * from games where status in ('active', 'pinned')
),
latest as (
    select distinct on (s.universe_id) s.*
    from snapshots s join g using (universe_id)
    where s.ts > now() - interval '3 days'
    order by s.universe_id, s.ts desc
),
win as (
    select s.universe_id,
        avg(s.playing) filter (where s.ts >  now() - interval '3 hours')                                             as avg_players_3h,
        avg(s.playing) filter (where s.ts >  now() - interval '27 hours'  and s.ts <= now() - interval '24 hours')  as avg_players_3h_yday,
        avg(s.playing) filter (where s.ts >  now() - interval '24 hours')                                            as avg_players_24h,
        max(s.playing) filter (where s.ts >  now() - interval '24 hours')                                            as peak_players_24h,
        avg(s.playing) filter (where s.ts >  now() - interval '192 hours' and s.ts <= now() - interval '168 hours') as avg_players_24h_week_ago
    from snapshots s join g using (universe_id)
    where s.ts > now() - interval '192 hours'
    group by s.universe_id
),
-- snapshot closest to 24h before the latest one (within +-6h)
p24 as (
    select l.universe_id, p.ts, p.visits, p.favorites
    from latest l
    cross join lateral (
        select s.ts, s.visits, s.favorites
        from snapshots s
        where s.universe_id = l.universe_id
          and s.ts between l.ts - interval '30 hours' and l.ts - interval '18 hours'
        order by abs(extract(epoch from s.ts - (l.ts - interval '24 hours')))
        limit 1
    ) p
),
-- snapshot closest to 96h before the latest one (within +-12h), for visit acceleration
p96 as (
    select l.universe_id, p.ts, p.visits
    from latest l
    cross join lateral (
        select s.ts, s.visits
        from snapshots s
        where s.universe_id = l.universe_id
          and s.ts between l.ts - interval '108 hours' and l.ts - interval '84 hours'
        order by abs(extract(epoch from s.ts - (l.ts - interval '96 hours')))
        limit 1
    ) p
),
rates as (
    select l.universe_id,
        (l.visits - p24.visits) * 86400.0 / nullif(extract(epoch from l.ts - p24.ts), 0)       as visits_per_day,
        (l.favorites - p24.favorites)                                                            as favorites_delta_24h,
        (l.visits - p24.visits)                                                                  as visits_delta_24h,
        (p24.visits - p96.visits) * 86400.0 / nullif(extract(epoch from p24.ts - p96.ts), 0)   as visits_per_day_prior_3d
    from latest l
    left join p24 using (universe_id)
    left join p96 using (universe_id)
),
last_chart as (
    select max(ts) as ts from chart_positions where ts > now() - interval '1 day'
),
chart_now as (
    select cp.universe_id,
        min(cp.rank) as best_chart_rank_now,
        count(*)     as chart_count_now,
        string_agg(coalesce(cp.sort_name, cp.sort_id) || ' #' || cp.rank, ', ' order by cp.rank) as charts_now
    from chart_positions cp join last_chart lc on cp.ts = lc.ts
    group by cp.universe_id
),
chart_ever as (
    select cp.universe_id, min(cp.rank) as best_chart_rank_ever, count(distinct cp.sort_id) as chart_sorts_ever
    from chart_positions cp join g using (universe_id)
    group by cp.universe_id
),
-- welcome badge = the badge with the highest awarded_count on the latest day
welcome as (
    select distinct on (b.universe_id)
        b.universe_id, b.past_day_awarded as new_players_per_day, b.name as welcome_badge, b.day as badge_day
    from badge_stats b join g using (universe_id)
    order by b.universe_id, b.day desc, b.awarded_count desc nulls last
),
updates_30d as (
    select c.universe_id, count(*) as updates_30d
    from game_changes c join g using (universe_id)
    where c.field = 'updated' and c.ts > now() - interval '30 days'
    group by c.universe_id
),
-- post-update lift for the most recent update: avg players 48h after vs 48h before
lift as (
    select g.universe_id,
        avg(s.playing) filter (where s.ts >  g.last_updated_at and s.ts <= g.last_updated_at + interval '48 hours') as avg_after,
        avg(s.playing) filter (where s.ts <  g.last_updated_at and s.ts >= g.last_updated_at - interval '48 hours') as avg_before,
        count(*)       filter (where s.ts >  g.last_updated_at)                                                      as n_after,
        count(*)       filter (where s.ts <  g.last_updated_at)                                                      as n_before
    from g join snapshots s
      on s.universe_id = g.universe_id
     and s.ts between g.last_updated_at - interval '48 hours' and g.last_updated_at + interval '48 hours'
    group by g.universe_id
)
select
    g.universe_id,
    g.root_place_id,
    g.name,
    g.icon_url,
    g.thumbnail_url,
    g.genre,
    g.genre_l2,
    g.creator_id,
    g.creator_name,
    g.creator_type,
    g.creator_verified,
    g.group_member_count,
    g.max_players,
    g.status,
    g.discovered_via,
    g.discovered_keyword,
    g.created_at,
    g.first_seen_at,
    g.last_updated_at,

    -- growth
    round((extract(epoch from now() - g.created_at) / 86400.0)::numeric, 2)                  as days_since_launch,
    round((extract(epoch from now() - g.first_seen_at) / 3600.0)::numeric, 1)                as hours_tracked,
    (now() - g.first_seen_at) < interval '24 hours'                                          as low_data,
    l.ts                                                                                     as last_snapshot_at,
    l.playing                                                                                as players_now,
    l.visits,
    l.favorites,
    l.up_votes,
    l.down_votes,
    round(100 * (w.avg_players_3h  / nullif(w.avg_players_3h_yday, 0)      - 1), 1)         as growth_24h_pct,
    round(100 * (w.avg_players_24h / nullif(w.avg_players_24h_week_ago, 0) - 1), 1)         as growth_7d_pct,
    round(w.avg_players_24h, 1)                                                              as avg_players_24h,
    w.peak_players_24h,
    round(w.peak_players_24h / nullif(w.avg_players_24h, 0), 2)                              as peak_vs_avg,
    round(r.visits_per_day)                                                                  as visits_per_day,
    round(l.visits / greatest(extract(epoch from now() - g.created_at) / 86400.0, 1.0 / 24)::numeric)
                                                                                             as visits_per_day_lifetime,
    round(r.visits_per_day / nullif(r.visits_per_day_prior_3d, 0), 2)                        as visit_acceleration,

    -- quality
    round(100.0 * l.up_votes / nullif(l.up_votes + l.down_votes, 0), 1)                      as like_ratio_pct,
    round(1000.0 * l.favorites / nullif(l.visits, 0), 2)                                     as favorites_per_1k_visits,
    round(1000.0 * r.favorites_delta_24h / nullif(r.visits_delta_24h, 0), 2)                 as daily_favorite_rate,

    -- retention (estimates: compare between games, not exact)
    round(w.avg_players_24h * 1440 / nullif(r.visits_per_day, 0), 1)                         as est_session_min,
    wb.new_players_per_day,
    wb.welcome_badge,

    -- discovery
    cn.best_chart_rank_now,
    cn.chart_count_now,
    cn.charts_now,
    ce.best_chart_rank_ever,
    ce.chart_sorts_ever,

    -- updates
    coalesce(u30.updates_30d, 0)                                                             as updates_30d,
    round((extract(epoch from now() - g.last_updated_at) / 3600.0)::numeric, 1)              as hours_since_update,
    case when lf.n_after >= 3 and lf.n_before >= 3
         then round(100 * (lf.avg_after / nullif(lf.avg_before, 0) - 1), 1) end              as post_update_lift_pct,

    now()                                                                                    as computed_at
from g
left join latest      l   using (universe_id)
left join win         w   using (universe_id)
left join rates       r   using (universe_id)
left join chart_now   cn  using (universe_id)
left join chart_ever  ce  using (universe_id)
left join welcome     wb  using (universe_id)
left join updates_30d u30 using (universe_id)
left join lift        lf  using (universe_id);

create unique index if not exists v_game_metrics_uid_idx on v_game_metrics (universe_id);

-- Supabase: keep the view away from the public API key until Phase 2 sets up access.
do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'revoke all on v_game_metrics from anon';
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute 'revoke all on v_game_metrics from authenticated';
    end if;
end $$;
