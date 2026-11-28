import { q, q1 } from "@/lib/db";
import { Tip } from "@/components/Tip";
import { TIPS } from "@/lib/metrics";
import { compact, days, num, pct } from "@/lib/format";

export const dynamic = "force-dynamic";

type Row = {
  label: string; games: number; d1k_n: number; d1k: number | null; dchart_n: number; dchart: number | null;
  likes: number | null; likes_top: number | null; favs: number | null; favs_top: number | null; session: number | null;
  peak: number | null; passes: number | null; pass_price: number | null;
};

const SEL = `
  count(*)::int as games,
  count(*) filter (where not days_to_1k_upper and days_to_1k is not null)::int as d1k_n,
  percentile_cont(0.5) within group (order by days_to_1k) filter (where not days_to_1k_upper) as d1k,
  count(*) filter (where not days_to_first_chart_upper and days_to_first_chart is not null)::int as dchart_n,
  percentile_cont(0.5) within group (order by days_to_first_chart) filter (where not days_to_first_chart_upper) as dchart,
  percentile_cont(0.5) within group (order by like_ratio_pct) as likes,
  percentile_cont(0.75) within group (order by like_ratio_pct) as likes_top,
  percentile_cont(0.5) within group (order by favorites_per_1k_visits) as favs,
  percentile_cont(0.75) within group (order by favorites_per_1k_visits) as favs_top,
  percentile_cont(0.5) within group (order by est_session_min) as session,
  percentile_cont(0.5) within group (order by peak_ccu_ever) as peak,
  percentile_cont(0.5) within group (order by pass_count) as passes,
  percentile_cont(0.5) within group (order by pass_median_price) filter (where pass_count > 0) as pass_price`;

export default async function BenchmarksPage() {
  const [all, byGenre] = await Promise.all([
    q1<Row>(`select 'All' as label, ${SEL} from v_game_metrics where peak_ccu_ever >= 1000`),
    q<Row>(`select coalesce(genre, 'Unknown') as label, ${SEL} from v_game_metrics where peak_ccu_ever >= 1000
            group by 1 having count(*) >= 3 order by games desc`),
  ]);
  const T = TIPS();
  const cards = all ? [
    { label: "Days to 1,000 CCU", tip: T.d1k, value: days(all.d1k), note: all.d1k_n < 5 ? `Only ${all.d1k_n} games measured exactly so far: grows as new launches are caught early` : `Median of ${all.d1k_n} games caught before they hit 1,000` },
    { label: "Days to first chart", tip: "Days from creation until Roblox first put it on any chart.", value: days(all.dchart), note: all.dchart_n < 5 ? `Only ${all.dchart_n} measured exactly so far` : `Median of ${all.dchart_n} games` },
    { label: "Likes", tip: T.likes, value: pct(all.likes), note: `Top quarter: ${pct(all.likes_top)} or more` },
    { label: "Favs / 1k", tip: T.favs, value: num(all.favs), note: `Top quarter: ${num(all.favs_top)} or more` },
    { label: "Session", tip: T.session, value: all.session == null ? "—" : Math.round(all.session) + " min", note: "Builds up as visits history grows" },
    { label: "Game passes", tip: T.passes, value: all.passes == null ? "—" : String(Math.round(all.passes)), note: all.pass_price ? `Median pass price R$${Math.round(all.pass_price)}` : "" },
  ] : [];

  return (
    <main className="page">
      <div>
        <h1>Launch benchmarks</h1>
        <p className="sub">What a successful new game looks like, from the {all?.games ?? 0} tracked games that reached 1,000 CCU. Use these as targets for your own launch.</p>
      </div>
      <div className="kpis" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))" }}>
        {cards.map((c) => (
          <div key={c.label} className="kpi">
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)" }}><Tip label={c.label} tip={c.tip} align="l" /></span>
            <span className="kpi-v">{c.value}</span>
            <span className="tiny">{c.note}</span>
          </div>
        ))}
      </div>
      <h2 style={{ fontSize: 17, marginTop: 8 }}>By genre</h2>
      <div className="tablebox">
        <table className="t">
          <thead>
            <tr>
              <th className="l">Genre</th>
              <th><Tip label="Games" tip="Tracked games in this genre that reached 1,000 CCU." /></th>
              <th><Tip label="Median peak CCU" tip="Half of them peaked higher than this, half lower." /></th>
              <th><Tip label="Median likes" tip={T.likes} /></th>
              <th><Tip label="Median favs / 1k" tip={T.favs} /></th>
              <th><Tip label="Median session" tip={T.session} /></th>
              <th><Tip label="Days to 1k" tip={T.d1k} align="r" /></th>
              <th><Tip label="Median passes" tip={T.passes} align="r" /></th>
            </tr>
          </thead>
          <tbody>
            {byGenre.map((g) => (
              <tr key={g.label}>
                <td className="l"><strong>{g.label}</strong></td>
                <td>{g.games}</td>
                <td>{compact(g.peak)}</td>
                <td>{pct(g.likes)}</td>
                <td>{num(g.favs)}</td>
                <td>{g.session == null ? "—" : Math.round(g.session) + " min"}</td>
                <td>{g.d1k_n ? days(g.d1k) + ` (${g.d1k_n})` : "—"}</td>
                <td>{g.passes == null ? "—" : Math.round(g.passes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="tiny" style={{ margin: 0 }}>
        Medians, so one huge hit doesn’t skew them. “Days to 1k” only counts games the tracker saw before they reached 1,000 CCU, so it fills in as new launches are caught early.
      </p>
    </main>
  );
}
