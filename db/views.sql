-- Views the dashboard reads. Recreated by:  python -m tracker init-db
--
--   v_game_metrics  one row per active or pinned game (materialized; refreshed after every
--                   track run and by the nightly maintain job)
--   v_formats       one row per format or tag (Trends page)
--   v_chart_now     every game on every Roblox chart in the latest run (Top & Trending page)
--
-- Windows use the snapshot closest to the target time. Growth needs history: 24h needs ~27h of
-- data, 7d ~8 days, 15d/30d that many days. `low_data` = tracked under 24h (growth unreliable).

drop view if exists v_formats;
drop view if exists v_chart_now;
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
-- daily averages 15 and 30 days ago (raw snapshots are only kept 14 days)
d15 as (
    select d.universe_id, d.avg_playing from snapshots_daily d join g using (universe_id)
    where d.day = (now() at time zone 'UTC')::date - 15
),
d30 as (
    select d.universe_id, d.avg_playing from snapshots_daily d join g using (universe_id)
    where d.day = (now() at time zone 'UTC')::date - 30
),
-- the game's first 24 hours in the tracker, for "growth since first seen"
first_day as (
    select g.universe_id,
        coalesce(
            (select avg(s.playing) from snapshots s
              where s.universe_id = g.universe_id
                and s.ts between g.first_seen_at and g.first_seen_at + interval '24 hours'),
            (select d.avg_playing from snapshots_daily d
              where d.universe_id = g.universe_id and d.day = (g.first_seen_at at time zone 'UTC')::date)
        ) as avg_playing
    from g
    where g.first_seen_at < now() - interval '24 hours'
),
-- best CCU ever seen
peak as (
    select g.universe_id,
        greatest(coalesce((select max(s.playing) from snapshots s where s.universe_id = g.universe_id), 0),
                 coalesce((select max(d.peak_playing) from snapshots_daily d where d.universe_id = g.universe_id), 0)
        ) as all_time_peak
    from g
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
-- snapshot closest to 96h before the latest one (within +-12h), for momentum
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
        min(cp.rank)                                    as best_chart_rank_now,
        (array_agg(coalesce(cp.sort_name, cp.sort_id) order by cp.rank))[1] as best_chart_now,
        count(*)                                        as chart_count_now,
        bool_or(cp.sort_id = 'top-earning')             as on_top_earning,
        bool_or(cp.sort_id = 'up-and-coming')           as on_up_and_coming,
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
passes as (
    select p.universe_id,
        count(*)                                                                as pass_count,
        min(p.price)                                                            as pass_min_price,
        percentile_cont(0.5) within group (order by p.price)                    as pass_median_price,
        max(p.price)                                                            as pass_max_price
    from game_passes p join g using (universe_id)
    where p.day = (select max(p2.day) from game_passes p2 where p2.universe_id = p.universe_id)
      and p.for_sale and p.price is not null
    group by p.universe_id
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
),
tagged as (
    select gt.universe_id, array_agg(t.name order by t.name) as tags
    from game_tags gt join tags t using (tag_id)
    group by gt.universe_id
),
formatted as (
    select gf.universe_id, array_agg(f.label order by f.label) as formats
    from game_formats gf join formats f using (format_id)
    where not f.hidden
    group by gf.universe_id
),
base as (
    select
        g.*,
        l.ts as last_snapshot_at, l.playing as players_now, l.visits, l.favorites, l.up_votes, l.down_votes,
        w.avg_players_3h, w.avg_players_3h_yday, w.avg_players_24h, w.peak_players_24h, w.avg_players_24h_week_ago,
        d15.avg_playing as avg_players_15d_ago, d30.avg_playing as avg_players_30d_ago,
        fd.avg_playing as avg_players_first_day, pk.all_time_peak,
        r.visits_per_day, r.visits_per_day_prior_3d, r.favorites_delta_24h, r.visits_delta_24h
    from g
    left join latest l    using (universe_id)
    left join win w       using (universe_id)
    left join d15         using (universe_id)
    left join d30         using (universe_id)
    left join first_day fd using (universe_id)
    left join peak pk     using (universe_id)
    left join rates r     using (universe_id)
)
select
    b.universe_id,
    b.root_place_id,
    b.name,
    b.icon_url,
    b.thumbnail_url,
    b.genre,
    b.genre_l2,
    b.creator_id,
    b.creator_name,
    b.creator_type,
    b.creator_verified,
    b.group_member_count,
    b.max_players,
    b.status,
    b.status = 'pinned'                                                                       as pinned,
    b.discovered_via,
    b.discovered_via = 'late_bloomer'                                                         as late_bloomer,
    b.discovered_keyword,
    b.build_effort,
    coalesce(tg.tags, '{}')                                                                   as tags,
    coalesce(fm.formats, '{}')                                                                as formats,
    b.created_at,
    b.first_seen_at,
    b.last_updated_at,

    -- age and data coverage
    round((extract(epoch from now() - b.created_at) / 86400.0)::numeric, 1)                  as days_since_created,
    round((extract(epoch from now() - b.first_seen_at) / 3600.0)::numeric, 1)                as hours_tracked,
    (now() - b.first_seen_at) < interval '24 hours'                                          as low_data,

    -- size
    b.last_snapshot_at,
    b.players_now                                                                            as ccu,
    b.visits,
    b.favorites,
    b.up_votes,
    b.down_votes,
    round(b.avg_players_24h, 1)                                                              as avg_ccu_24h,
    b.peak_players_24h                                                                       as peak_ccu_24h,
    b.all_time_peak                                                                          as peak_ccu_ever,

    -- growth (CCU now vs. the same window back then), one column per period
    round(100 * (b.avg_players_3h  / nullif(b.avg_players_3h_yday, 0)      - 1), 1)         as growth_24h_pct,
    round(100 * (b.avg_players_24h / nullif(b.avg_players_24h_week_ago, 0) - 1), 1)         as growth_7d_pct,
    round(100 * (b.avg_players_24h / nullif(b.avg_players_15d_ago, 0)      - 1), 1)         as growth_15d_pct,
    round(100 * (b.avg_players_24h / nullif(b.avg_players_30d_ago, 0)      - 1), 1)         as growth_30d_pct,
    round(100 * (b.avg_players_24h / nullif(b.avg_players_first_day, 0)    - 1), 1)         as growth_since_first_seen_pct,

    -- momentum: visits today vs. average of the 3 days before (+ = speeding up)
    round(100 * (b.visits_per_day / nullif(b.visits_per_day_prior_3d, 0) - 1))              as momentum_pct,
    -- how far below its best ever (0 = at its best)
    round(100 * (b.players_now::numeric / nullif(b.all_time_peak, 0) - 1))                   as from_peak_pct,
    -- traffic: steady / bumpy / spiky (peak vs. average over 24h)
    round(b.peak_players_24h / nullif(b.avg_players_24h, 0), 2)                              as peak_vs_avg,
    case when b.avg_players_24h is null or b.avg_players_24h = 0 then null
         when b.peak_players_24h / b.avg_players_24h >= 3 then 'spiky'
         when b.peak_players_24h / b.avg_players_24h >= 2 then 'bumpy'
         else 'steady' end                                                                   as traffic,
    round(b.visits_per_day)                                                                  as visits_per_day,
    round(b.visits / greatest(extract(epoch from now() - b.created_at) / 86400.0, 1.0 / 24)::numeric)
                                                                                             as visits_per_day_lifetime,

    -- quality
    round(100.0 * b.up_votes / nullif(b.up_votes + b.down_votes, 0), 1)                      as like_ratio_pct,
    round(1000.0 * b.favorites / nullif(b.visits, 0), 2)                                     as favorites_per_1k_visits,
    round(1000.0 * b.favorites_delta_24h / nullif(b.visits_delta_24h, 0), 2)                 as daily_favorite_rate,

    -- retention (estimates: compare between games, not exact)
    round(b.avg_players_24h * 1440 / nullif(b.visits_per_day, 0), 1)                         as est_session_min,
    wb.new_players_per_day,
    wb.welcome_badge,

    -- launch speed ("upper" = it was already past it when first seen, so the real number is at most this)
    round((extract(epoch from b.first_1k_at - b.created_at) / 86400.0)::numeric, 1)          as days_to_1k,
    coalesce(b.first_1k_upper, false)                                                        as days_to_1k_upper,
    round((extract(epoch from b.first_chart_at - b.created_at) / 86400.0)::numeric, 1)       as days_to_first_chart,
    coalesce(b.first_chart_at <= b.first_seen_at + interval '2 hours', false)                as days_to_first_chart_upper,

    -- discovery
    cn.best_chart_rank_now,
    cn.best_chart_now,
    coalesce(cn.chart_count_now, 0)                                                          as chart_count_now,
    coalesce(cn.on_top_earning, false)                                                       as on_top_earning,
    coalesce(cn.on_up_and_coming, false)                                                     as on_up_and_coming,
    cn.charts_now,
    ce.best_chart_rank_ever,
    ce.chart_sorts_ever,

    -- studio: earlier hits = the creator's other public games with 1M+ visits
    cs.games_count                                                                           as creator_games_count,
    case when cs.creator_id is null then null
         else cardinality(array_remove(cs.hit_ids, b.universe_id)) end                       as creator_other_hits,
    cs.best_game_name                                                                        as creator_best_game,
    cs.best_game_visits                                                                      as creator_best_game_visits,

    -- monetization
    coalesce(ps.pass_count, 0)                                                               as pass_count,
    ps.pass_min_price,
    round(ps.pass_median_price::numeric)                                                     as pass_median_price,
    ps.pass_max_price,
    b.price                                                                                  as paid_access_price,

    -- updates
    coalesce(u30.updates_30d, 0)                                                             as updates_30d,
    round((extract(epoch from now() - b.last_updated_at) / 3600.0)::numeric, 1)              as hours_since_update,
    case when lf.n_after >= 3 and lf.n_before >= 3
         then round(100 * (lf.avg_after / nullif(lf.avg_before, 0) - 1), 1) end              as post_update_lift_pct,

    now()                                                                                    as computed_at
from base b
left join chart_now   cn  using (universe_id)
left join chart_ever  ce  using (universe_id)
left join welcome     wb  using (universe_id)
left join passes      ps  using (universe_id)
left join updates_30d u30 using (universe_id)
left join lift        lf  using (universe_id)
left join tagged      tg  using (universe_id)
left join formatted   fm  using (universe_id)
left join creator_stats cs on cs.creator_id = b.creator_id and cs.creator_type = b.creator_type;

create unique index if not exists v_game_metrics_uid_idx on v_game_metrics (universe_id);


-- Trends page: one row per format (found automatically) or tag (yours)
create view v_formats as
with members as (
    select 'format'::text as kind, f.format_id as id, f.label, f.watched, gf.universe_id
    from formats f join game_formats gf using (format_id)
    where not f.hidden
    union all
    select 'tag', t.tag_id, t.name, t.watched, gt.universe_id
    from tags t join game_tags gt using (tag_id)
),
wk as (select date_trunc('week', now()) as w0)
select
    m.kind, m.id, m.label, m.watched,
    count(*)                                                                                  as games,
    -- games created per week, oldest first; the last 2 weeks keep filling in as games break out
    array[
        count(*) filter (where gm.created_at >= wk.w0 - interval '4 weeks' and gm.created_at < wk.w0 - interval '3 weeks'),
        count(*) filter (where gm.created_at >= wk.w0 - interval '3 weeks' and gm.created_at < wk.w0 - interval '2 weeks'),
        count(*) filter (where gm.created_at >= wk.w0 - interval '2 weeks' and gm.created_at < wk.w0 - interval '1 week'),
        count(*) filter (where gm.created_at >= wk.w0 - interval '1 week'  and gm.created_at < wk.w0),
        count(*) filter (where gm.created_at >= wk.w0)
    ]                                                                                         as launches_per_week,
    (wk.w0 - interval '4 weeks')::date                                                        as first_week_start,
    min(gm.created_at)                                                                        as first_created,
    sum(gm.ccu)                                                                               as ccu_total,
    round(avg(gm.growth_24h_pct), 1)                                                          as avg_growth_24h_pct,
    round(avg(gm.growth_7d_pct), 1)                                                           as avg_growth_7d_pct,
    round(avg(gm.growth_15d_pct), 1)                                                          as avg_growth_15d_pct,
    round(avg(gm.growth_30d_pct), 1)                                                          as avg_growth_30d_pct,
    round(avg(gm.from_peak_pct), 1)                                                           as avg_from_peak_pct,
    round(avg(gm.like_ratio_pct), 1)                                                          as avg_like_ratio_pct,
    round(avg(gm.favorites_per_1k_visits), 2)                                                 as avg_favs_per_1k,
    (array_agg(gm.name order by gm.ccu desc nulls last))[1:3]                                 as top_games,
    (array_agg(gm.universe_id order by gm.ccu desc nulls last))[1:3]                          as top_ids,
    -- wave stage: cooling = players falling; crowded = 10+ games; early = up to 4; else growing
    case when avg(gm.growth_7d_pct) is null then 'new'
         when avg(gm.growth_7d_pct) < 0    then 'cooling'
         when count(*) >= 10              then 'crowded'
         when count(*) <= 4               then 'early'
         else 'growing' end                                                                   as wave_stage
from members m
join v_game_metrics gm using (universe_id)
cross join wk
group by m.kind, m.id, m.label, m.watched, wk.w0;


-- Top & Trending page: every game on every Roblox chart in the latest run, old games included
create view v_chart_now as
with t as (select max(ts) as now_ts from chart_positions),
p as (
    select (select max(cp.ts) from chart_positions cp where cp.ts <= t.now_ts - interval '23 hours')          as ts_24h,
           (select max(cp.ts) from chart_positions cp where cp.ts <= t.now_ts - interval '7 days' + interval '1 hour') as ts_7d,
           (select min(cp.ts) from chart_positions cp)                                                       as ts_first
    from t
)
select
    cp.sort_id,
    cp.sort_name,
    cp.rank,
    cp.universe_id,
    coalesce(g.name, k.name)                                                as name,
    coalesce(g.created_at, k.created_at)                                    as created_at,
    round((extract(epoch from now() - coalesce(g.created_at, k.created_at)) / 86400.0)::numeric) as days_since_created,
    cp.player_count                                                         as ccu,
    round(100.0 * cp.up_votes / nullif(cp.up_votes + cp.down_votes, 0), 1)  as like_ratio_pct,
    r24.rank                                                                as rank_24h_ago,
    r7.rank                                                                 as rank_7d_ago,
    rf.rank                                                                 as rank_first_seen,
    p.ts_24h, p.ts_7d, p.ts_first,
    coalesce(g.status in ('active', 'pinned'), false)                       as tracked,
    g.status,
    coalesce(g.icon_url, k.icon_url)                                        as icon_url,
    cp.ts
from chart_positions cp
cross join t
cross join p
left join games g           on g.universe_id = cp.universe_id
left join known_universes k on k.universe_id = cp.universe_id
left join chart_positions r24 on r24.ts = p.ts_24h   and r24.sort_id = cp.sort_id and r24.universe_id = cp.universe_id
left join chart_positions r7  on r7.ts  = p.ts_7d    and r7.sort_id  = cp.sort_id and r7.universe_id  = cp.universe_id
left join chart_positions rf  on rf.ts  = p.ts_first and rf.sort_id  = cp.sort_id and rf.universe_id  = cp.universe_id
where cp.ts = t.now_ts;


-- Supabase: keep every view away from the public API key (the dashboard reads server-side),
-- and give the dashboard's own login read access again (recreating a view drops its grants)
do $$
declare v text; r text;
begin
    foreach v in array array['v_game_metrics', 'v_formats', 'v_chart_now'] loop
        foreach r in array array['anon', 'authenticated'] loop
            if exists (select 1 from pg_roles where rolname = r) then
                execute format('revoke all on %I from %I', v, r);
            end if;
        end loop;
        if exists (select 1 from pg_roles where rolname = 'dashboard_app') then
            execute format('grant select on %I to dashboard_app', v);
        end if;
    end loop;
end $$;
