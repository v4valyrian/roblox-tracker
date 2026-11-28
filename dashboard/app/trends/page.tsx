import { q } from "@/lib/db";
import { Trends, type FormatRow, type Member } from "@/components/Trends";

export const dynamic = "force-dynamic";

const AGG = `
    count(*)::int                                                                         as games,
    array[
        count(*) filter (where gm.created_at >= wk.w0 - interval '4 weeks' and gm.created_at < wk.w0 - interval '3 weeks'),
        count(*) filter (where gm.created_at >= wk.w0 - interval '3 weeks' and gm.created_at < wk.w0 - interval '2 weeks'),
        count(*) filter (where gm.created_at >= wk.w0 - interval '2 weeks' and gm.created_at < wk.w0 - interval '1 week'),
        count(*) filter (where gm.created_at >= wk.w0 - interval '1 week'  and gm.created_at < wk.w0),
        count(*) filter (where gm.created_at >= wk.w0)
    ]::int[]                                                                              as launches_per_week,
    (wk.w0 - interval '4 weeks')::date::text                                              as first_week_start,
    min(gm.created_at)                                                                    as first_created,
    sum(gm.ccu)::bigint                                                                   as ccu_total,
    round(avg(gm.growth_24h_pct), 1) as avg_growth_24h_pct, round(avg(gm.growth_7d_pct), 1) as avg_growth_7d_pct,
    round(avg(gm.growth_15d_pct), 1) as avg_growth_15d_pct, round(avg(gm.growth_30d_pct), 1) as avg_growth_30d_pct,
    round(avg(gm.from_peak_pct), 1)                                                       as avg_from_peak_pct,
    round(avg(gm.like_ratio_pct), 1)                                                      as avg_like_ratio_pct,
    round(avg(gm.favorites_per_1k_visits), 2)                                             as avg_favs_per_1k,
    (array_agg(gm.name order by gm.ccu desc nulls last))[1:3]                             as top_games,
    (array_agg(gm.universe_id order by gm.ccu desc nulls last))[1:3]                      as top_ids,
    case when avg(gm.growth_7d_pct) is null then 'new' when avg(gm.growth_7d_pct) < 0 then 'cooling'
         when count(*) >= 10 then 'crowded' when count(*) <= 4 then 'early' else 'growing' end as wave_stage`;

export default async function TrendsPage() {
  const [formats, genres, members] = await Promise.all([
    q<FormatRow>(`select kind, id::int, label, watched, games::int, launches_per_week, first_week_start::text, first_created,
                         ccu_total::bigint, avg_growth_24h_pct, avg_growth_7d_pct, avg_growth_15d_pct, avg_growth_30d_pct,
                         avg_from_peak_pct, avg_like_ratio_pct, avg_favs_per_1k, top_games, top_ids, wave_stage
                  from v_formats`),
    q<FormatRow>(`select 'genre' as kind, 0 as id, coalesce(gm.genre, 'Unknown') as label, false as watched, ${AGG}
                  from v_game_metrics gm cross join (select date_trunc('week', now()) as w0) wk
                  group by coalesce(gm.genre, 'Unknown'), wk.w0`),
    q<Member>(`select 'format' as kind, gf.format_id::int as id, gm.universe_id, gm.name, gm.ccu, gm.icon_url, gm.thumbnail_url,
                      gm.on_top_earning, gm.days_since_created, gm.genre
               from game_formats gf join v_game_metrics gm using (universe_id)
               union all
               select 'tag', gt.tag_id::int, gm.universe_id, gm.name, gm.ccu, gm.icon_url, gm.thumbnail_url,
                      gm.on_top_earning, gm.days_since_created, gm.genre
               from game_tags gt join v_game_metrics gm using (universe_id)`),
  ]);
  return (
    <main className="page">
      <Trends formats={formats} genres={genres} members={members} />
    </main>
  );
}
