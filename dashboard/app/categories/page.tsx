import Link from "next/link";
import { q, q1 } from "@/lib/db";
import { compact, createdLabel, int, pct, signColor, signedPct } from "@/lib/format";
import { GameIcon } from "@/components/GameIcon";
import { Tip } from "@/components/Tip";
import { TrackButton } from "@/components/TrackButton";

export const dynamic = "force-dynamic";

const PERIODS = [
  { days: 1, label: "Today", long: "today", prev: "yesterday" },
  { days: 7, label: "7 days", long: "the last 7 days", prev: "the 7 days before" },
  { days: 30, label: "30 days", long: "the last 30 days", prev: "the 30 days before" },
];

type Cat = { genre: string; games: number; ccu: number | null; prev_ccu: number | null; new_games: number; top_names: string[]; top_ids: number[]; top_icons: (string | null)[] };
type G = {
  universe_id: number; name: string | null; icon_url: string | null; avg_ccu: number | null; peak_ccu: number | null;
  prev_ccu: number | null; days_on: number; best_rank: number | null; best_sort: string | null;
  up_votes: number | null; down_votes: number | null; days_since_created: number | null; tracked: boolean; queued: boolean; is_new: boolean;
};

// one CCU number per game per period: its average over the days it was on a chart
const GAME_CTE = `
  first_day as (select min(day) as d from chart_daily),
  cur as (select universe_id, avg(avg_ccu) as ccu, max(peak_ccu) as peak, min(best_rank) as best_rank, count(*)::int as days_on,
                 (array_agg(best_sort order by best_rank))[1] as best_sort,
                 (array_agg(up_votes order by day desc))[1] as up_votes, (array_agg(down_votes order by day desc))[1] as down_votes
          from chart_daily where day > current_date - $1::int group by universe_id),
  prev as (select universe_id, avg(avg_ccu) as ccu from chart_daily
           where day > current_date - 2 * $1::int and day <= current_date - $1::int group by universe_id),
  firsts as (select universe_id, min(day) as first_day from chart_daily group by universe_id),
  genre as (select k.universe_id, coalesce(g.genre, k.genre, 'Unknown') as genre, coalesce(g.name, k.name) as name,
                   coalesce(g.icon_url, k.icon_url) as icon_url, coalesce(g.created_at, k.created_at) as created_at,
                   coalesce(g.status in ('active', 'pinned'), false) as tracked
            from known_universes k left join games g using (universe_id))`;

export default async function CategoriesPage({ searchParams }: { searchParams: Promise<{ period?: string; cat?: string }> }) {
  const sp = await searchParams;
  const period = PERIODS.find((p) => String(p.days) === sp.period) ?? PERIODS[1];
  const N = period.days;

  const coverage = await q1<{ first: string | null; days: number; data_days: number }>(
    `select min(day)::text as first, (current_date - min(day) + 1)::int as days,
            (select count(distinct day)::int from chart_daily where day > current_date - $1::int) as data_days
     from chart_daily`, [N]);
  const fullPrev = (coverage?.days ?? 0) >= 2 * N; // the previous period is fully covered by history

  const cats = await q<Cat>(
    `with ${GAME_CTE},
     joined as (
        select gn.genre, coalesce(cur.universe_id, prev.universe_id) as universe_id, cur.ccu, prev.ccu as prev_ccu,
               gn.name, gn.icon_url, f.first_day
        from cur full join prev using (universe_id)
        join genre gn on gn.universe_id = coalesce(cur.universe_id, prev.universe_id)
        left join firsts f on f.universe_id = coalesce(cur.universe_id, prev.universe_id)
     )
     select genre,
            count(*) filter (where ccu is not null)::int as games,
            round(sum(ccu))::bigint as ccu,
            round(sum(prev_ccu))::bigint as prev_ccu,
            count(*) filter (where ccu is not null and first_day > (select d from first_day) and first_day > current_date - $1::int)::int as new_games,
            (array_agg(name order by ccu desc nulls last) filter (where ccu is not null))[1:3] as top_names,
            (array_agg(universe_id order by ccu desc nulls last) filter (where ccu is not null))[1:3] as top_ids,
            (array_agg(icon_url order by ccu desc nulls last) filter (where ccu is not null))[1:3] as top_icons
     from joined group by genre having count(*) filter (where ccu is not null) > 0
     order by ccu desc nulls last`, [N]);

  const selected = cats.find((c) => c.genre === sp.cat) ?? cats[0];
  const games = selected
    ? await q<G>(
        `with ${GAME_CTE}
         select cur.universe_id, gn.name, gn.icon_url, round(cur.ccu)::int as avg_ccu, cur.peak as peak_ccu,
                round(prev.ccu)::int as prev_ccu, cur.days_on, cur.best_rank, cur.best_sort, cur.up_votes, cur.down_votes,
                round(extract(epoch from now() - gn.created_at) / 86400)::int as days_since_created, gn.tracked,
                exists (select 1 from track_requests t where t.universe_id = cur.universe_id and t.processed_at is null) as queued,
                (f.first_day > (select d from first_day) and f.first_day > current_date - $1::int) as is_new
         from cur join genre gn using (universe_id) left join prev using (universe_id) left join firsts f using (universe_id)
         where gn.genre = $2
         order by cur.ccu desc nulls last limit 50`, [N, selected.genre])
    : [];

  const daysCovered = coverage?.data_days ?? 0; // days in this period that actually have chart data
  const href = (p: number, cat?: string) => `/categories?period=${p}${cat ? `&cat=${encodeURIComponent(cat)}` : ""}`;
  const change = (cur: number | null, prev: number | null) => (fullPrev && cur != null && prev ? (100 * (cur - prev)) / prev : null);

  return (
    <main className="page">
      <div>
        <h1>Categories</h1>
        <p className="sub">Every Roblox category ranked by players across the games on Roblox’s charts, old games included. Click one for its top games.</p>
      </div>

      <div className="card pad row" style={{ gap: "12px 24px" }}>
        <div className="row">
          <span id="p-l" style={{ fontSize: 13, fontWeight: 700 }}>Period</span>
          <div role="group" aria-labelledby="p-l" className="seg">
            {PERIODS.map((p) => (
              <Link key={p.days} href={href(p.days, selected?.genre)} aria-current={p.days === N ? "true" : undefined}
                style={{ height: 40, padding: "0 16px", display: "inline-flex", alignItems: "center", fontSize: 13, fontWeight: 600, textDecoration: "none",
                  borderLeft: p.days === 1 ? 0 : "1px solid var(--input)", background: p.days === N ? "var(--accent-soft)" : "var(--surface)", color: p.days === N ? "var(--accent-ink)" : "var(--text-2)" }}>
                {p.label}
              </Link>
            ))}
          </div>
        </div>
        <span className="tiny" style={{ flex: "1 1 320px" }}>
          CCU = each game’s average while it was on a chart during {period.long}, added up for the category.
          {coverage?.first && daysCovered < N ? ` History starts ${new Date(coverage.first).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, so this period has ${daysCovered} day${daysCovered === 1 ? "" : "s"} of data out of ${N} so far.` : ""}
          {!fullPrev ? ` Change vs ${period.prev} appears once that much history exists.` : ""}
        </span>
      </div>

      <div className="tablebox">
        <table className="t" style={{ minWidth: 960 }}>
          <thead>
            <tr>
              <th className="l" style={{ width: 40 }}>#</th>
              <th className="l"><Tip label="Category" tip="Roblox’s own genre for each game." align="l" /></th>
              <th><Tip label="Games on charts" tip={`How many games of this category were on any Roblox chart during ${period.long}.`} /></th>
              <th className="sorted"><Tip label="CCU" tip={`Players across the category’s chart games: each game’s average CCU during ${period.long}, added up.`} /></th>
              <th><Tip label={"Change vs " + period.prev} tip={`How the category’s CCU compares with ${period.prev}. + = the category is growing.`} /></th>
              <th><Tip label="New on charts" tip={`Games that reached a Roblox chart for the first time during ${period.long}. Many new entries = a category heating up (or getting crowded).`} /></th>
              <th className="l"><Tip label="Top games" tip="Its three biggest games in this period." align="r" /></th>
            </tr>
          </thead>
          <tbody>
            {cats.map((c, i) => {
              const ch = change(c.ccu, c.prev_ccu);
              const on = c.genre === selected?.genre;
              return (
                <tr key={c.genre} style={{ background: on ? "#f5f8ff" : undefined }}>
                  <td className="l" style={{ font: "700 15px var(--font-head)" }}>{i + 1}</td>
                  <td className="l"><Link href={href(N, c.genre)} style={{ fontWeight: 700, fontSize: 14, color: "var(--text)", textDecoration: on ? "underline" : "none" }} aria-current={on ? "true" : undefined}>{c.genre}</Link></td>
                  <td>{c.games}</td>
                  <td className="hl">{int(c.ccu)}</td>
                  <td style={{ color: signColor(ch), fontWeight: 600 }}>{signedPct(ch)}</td>
                  <td>{c.new_games || "—"}</td>
                  <td className="l">
                    <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                      {c.top_names.map((n, j) => (
                        <span key={j} className="row" style={{ gap: 6, flexWrap: "nowrap", border: "1px solid var(--border)", borderRadius: 8, padding: "3px 8px 3px 3px", maxWidth: 180 }} title={n}>
                          <GameIcon id={c.top_ids[j]} name={n} url={c.top_icons[j]} size="sm" />
                          <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis" }}>{n}</span>
                        </span>
                      ))}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {cats.length === 0 && <div className="empty">No chart history yet.</div>}
      </div>

      {selected && (
        <section aria-label={"Top games in " + selected.genre} className="card" style={{ padding: "20px 0 0", overflow: "hidden" }}>
          <div className="row between" style={{ padding: "0 20px 12px" }}>
            <div>
              <h2 style={{ font: "700 22px var(--font-head)" }}>Top {selected.genre} games · {period.long}</h2>
              <p className="small" style={{ margin: "4px 0 0" }}>
                Ranked by average CCU while on Roblox’s charts. {compact(selected.ccu)} players across {selected.games} games{selected.new_games ? ` · ${selected.new_games} new on charts` : ""}.
              </p>
            </div>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="t" style={{ minWidth: 960 }}>
              <thead>
                <tr>
                  <th className="l" style={{ width: 40 }}>#</th>
                  <th className="l">Game</th>
                  <th className="sorted"><Tip label="Avg CCU" tip={`Average CCU while it was on a chart during ${period.long}.`} /></th>
                  <th><Tip label="Peak CCU" tip="Highest CCU seen on a chart pull in this period." /></th>
                  <th><Tip label={"Change vs " + period.prev} tip={`Its average CCU compared with ${period.prev}.`} /></th>
                  <th><Tip label="Days on charts" tip={`On how many of the ${daysCovered} days with data it appeared on at least one Roblox chart. More days = a steady hit, not a one-day spike.`} /></th>
                  <th className="l"><Tip label="Best rank" tip="Its best position on any Roblox chart in this period." /></th>
                  <th><Tip label="Likes" tip="Share of votes that are likes: likes ÷ (likes + dislikes)." /></th>
                  <th><Tip label="Created" tip="When the game was created in Roblox Studio (Roblox has no public release date)." align="r" /></th>
                  <th className="l"><Tip label="In your tracker" tip="Tracked games have full history and a game page. “+ Track it” adds a game on the next hourly run." align="r" /></th>
                </tr>
              </thead>
              <tbody>
                {games.map((g, i) => {
                  const ch = change(g.avg_ccu, g.prev_ccu);
                  const likes = g.up_votes != null && g.down_votes != null && g.up_votes + g.down_votes > 0 ? (100 * g.up_votes) / (g.up_votes + g.down_votes) : null;
                  return (
                    <tr key={g.universe_id}>
                      <td className="l" style={{ font: "700 15px var(--font-head)" }}>{i + 1}</td>
                      <td className="l">
                        <span className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                          <GameIcon id={g.universe_id} name={g.name ?? "?"} url={g.icon_url} size="sm" />
                          {g.tracked ? <Link href={`/game/${g.universe_id}`} className="gname" style={{ color: "var(--text)", textDecoration: "none" }}>{g.name}</Link> : <span className="gname">{g.name}</span>}
                          {g.is_new && <span className="badge b-new">New on charts</span>}
                        </span>
                      </td>
                      <td className="hl">{int(g.avg_ccu)}</td>
                      <td>{int(g.peak_ccu)}</td>
                      <td style={{ color: signColor(ch), fontWeight: 600 }}>{signedPct(ch)}</td>
                      <td>{g.days_on} / {daysCovered}</td>
                      <td className="l">{g.best_rank ? <><strong>#{g.best_rank}</strong> <span className="tiny">{g.best_sort}</span></> : "—"}</td>
                      <td>{pct(likes)}</td>
                      <td style={{ color: (g.days_since_created ?? 0) > 60 ? "var(--muted)" : undefined }}>{createdLabel(g.days_since_created)}</td>
                      <td className="l">{g.tracked ? <Link href={`/game/${g.universe_id}`} className="badge b-earn" style={{ textDecoration: "none" }}>Tracked · open</Link> : <TrackButton id={g.universe_id} queued={g.queued} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}
