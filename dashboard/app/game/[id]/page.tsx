import Link from "next/link";
import { notFound } from "next/navigation";
import { q, q1 } from "@/lib/db";
import { TIPS } from "@/lib/metrics";
import { compact, createdLabel, days, fromPeak, fromPeakColor, int, num, pct, robloxUrl, signColor, signedPct } from "@/lib/format";
import { Bars, LineChart, type Marker, type Pt } from "@/components/Charts";
import { GameIcon } from "@/components/GameIcon";
import { PinButton, TagEditor } from "@/components/GameControls";
import { Tip } from "@/components/Tip";

export const dynamic = "force-dynamic";

type M = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const RANGES = { "24h": 1, "7d": 7, "30d": 30 } as const;
const T = TIPS();

export default async function GamePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ range?: string }> }) {
  const { id: idStr } = await params;
  const { range: r } = await searchParams;
  const id = Number(idStr);
  if (!Number.isFinite(id)) notFound();
  const range = (r && r in RANGES ? r : "7d") as keyof typeof RANGES;
  const daysBack = RANGES[range];

  const m = await q1<M>("select * from v_game_metrics where universe_id = $1", [id]);
  // your own edits (tags, effort, pin) are read live: the metrics view only refreshes hourly
  const live = await q1<M>(
    `select g.*, coalesce((select array_agg(t.name order by t.name) from game_tags gt join tags t using (tag_id)
                           where gt.universe_id = g.universe_id), '{}') as live_tags
     from games g where g.universe_id = $1`, [id]);
  if (!live) notFound();
  const g: M = { ...(m ?? {}), ...live, ccu: m?.ccu ?? null, icon_url: live.icon_url ?? m?.icon_url };

  const [snaps, daily, changes, badges, passes, chartHist, allTags] = await Promise.all([
    daysBack <= 14
      ? q<{ ts: string; playing: number }>("select ts, playing from snapshots where universe_id = $1 and ts > now() - make_interval(days => $2) order by ts", [id, daysBack])
      : q<{ ts: string; playing: number }>(
          `select day::timestamptz + interval '12 hours' as ts, avg_playing as playing from snapshots_daily where universe_id = $1 and day > current_date - 30
           union all select date_trunc('day', now()) + interval '12 hours', avg(playing) from snapshots where universe_id = $1 and ts >= date_trunc('day', now())
           order by 1`, [id]),
    q<{ day: string; visits_end: number; favorites_end: number }>(
      `select day::text, visits_end, favorites_end from snapshots_daily where universe_id = $1 and day > current_date - 15
       union all select (now() at time zone 'UTC')::date::text, max(visits), max(favorites) from snapshots where universe_id = $1 and ts >= date_trunc('day', now())
       order by 1`, [id]),
    q<{ ts: string; field: string; old_value: string | null; new_value: string | null }>(
      "select ts, field, old_value, new_value from game_changes where universe_id = $1 order by ts desc limit 40", [id]),
    q<{ name: string; awarded_count: number; past_day_awarded: number }>(
      `select name, awarded_count, past_day_awarded from badge_stats where universe_id = $1
       and day = (select max(day) from badge_stats where universe_id = $1) order by awarded_count desc nulls last limit 12`, [id]),
    q<{ name: string; price: number | null; for_sale: boolean }>(
      `select name, price, for_sale from game_passes where universe_id = $1
       and day = (select max(day) from game_passes where universe_id = $1) order by price nulls last`, [id]),
    q<{ ts: string; sort_name: string; rank: number }>(
      `with top as (select sort_id from chart_positions where universe_id = $1 and ts > now() - interval '7 days'
                    group by sort_id order by count(*) desc, min(rank) limit 2)
       select cp.ts, coalesce(cp.sort_name, cp.sort_id) as sort_name, cp.rank from chart_positions cp join top using (sort_id)
       where cp.universe_id = $1 and cp.ts > now() - interval '7 days' order by cp.ts`, [id]),
    q<{ name: string }>("select name from tags order by name"),
  ]);

  const now = Date.now();
  const from = now - daysBack * 86_400_000;
  const ccuPts: Pt[] = snaps.map((s) => ({ t: new Date(s.ts).getTime(), v: Number(s.playing) }));
  const colors: Record<string, string> = { updated: "#B54708", name: "#6941C6", icon: "#6941C6", thumbnail: "#6941C6", description: "#98A2B3" };
  const markers: Marker[] = changes
    .filter((c) => c.field !== "description")
    .map((c) => ({
      t: c.field === "updated" && c.new_value ? new Date(c.new_value).getTime() : new Date(c.ts).getTime(),
      label: c.field === "updated" ? "Update" : c.field === "name" ? "Renamed" : c.field === "icon" ? "New icon" : "New thumbnail",
      color: colors[c.field],
    }))
    .reverse();

  // visits per day = growth of the visit counter between daily snapshots, divided by the days between
  // them (a gap in collection would otherwise show two days as one)
  const visitsBars = daily.slice(1).map((d, i) => {
    const gapDays = Math.max(1, Math.round((new Date(d.day).getTime() - new Date(daily[i].day).getTime()) / 86_400_000));
    return {
      label: new Date(d.day).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
      value: Math.max(0, Number(d.visits_end) - Number(daily[i].visits_end)) / gapDays,
    };
  });
  const favPts: Pt[] = daily.filter((d) => d.visits_end).map((d) => ({ t: new Date(d.day).getTime() + 43_200_000, v: (1000 * Number(d.favorites_end)) / Number(d.visits_end) }));
  const rankSeries = Object.values(
    chartHist.reduce<Record<string, { name: string; pts: Pt[] }>>((acc, h) => {
      (acc[h.sort_name] ??= { name: h.sort_name, pts: [] }).pts.push({ t: new Date(h.ts).getTime(), v: h.rank });
      return acc;
    }, {}),
  );
  const welcome = badges[0];

  const kpis = [
    { label: "CCU", tip: T.ccu, value: int(g.ccu), note: m?.peak_ccu_24h ? `Highest in 24h: ${int(m.peak_ccu_24h)}` : "", color: undefined },
    { label: "Growth · 7d", tip: T.growth, value: signedPct(m?.growth_7d_pct), note: "All periods under the chart", color: signColor(m?.growth_7d_pct) },
    { label: "Momentum", tip: T.momentum, value: signedPct(m?.low_data ? null : m?.momentum_pct), note: m?.momentum_pct == null ? "Needs 4 days of history" : m.momentum_pct > 0 ? "Speeding up" : "Slowing down", color: signColor(m?.momentum_pct) },
    { label: "From peak", tip: T.frompeak, value: fromPeak(m?.from_peak_pct), note: m?.peak_ccu_ever ? `Best ever: ${int(m.peak_ccu_ever)}` : "", color: fromPeakColor(m?.from_peak_pct) },
    { label: "Traffic", tip: T.traffic, value: m?.traffic ? m.traffic[0].toUpperCase() + m.traffic.slice(1) : "—", note: m?.peak_vs_avg ? `Peak is ${num(m.peak_vs_avg, 1)}× the 24h average` : "", color: m?.traffic === "spiky" ? "var(--warn)" : m?.traffic === "steady" ? "var(--ok)" : undefined },
    { label: "Likes", tip: T.likes, value: pct(m?.like_ratio_pct), note: m ? `${compact(m.up_votes)} likes · ${compact(m.down_votes)} dislikes` : "", color: undefined },
    { label: "Favs / 1k", tip: T.favs, value: num(m?.favorites_per_1k_visits), note: m ? `${compact(m.favorites)} favorites total` : "", color: undefined },
    { label: "Session", tip: T.session, value: m?.est_session_min == null ? "—" : Math.round(m.est_session_min) + " min", note: "Estimate: compare games", color: undefined },
    { label: "New players / day", tip: T.newplayers, value: compact(m?.new_players_per_day), note: welcome ? `“${welcome.name}” badge` : "", color: undefined },
  ];
  const growths = [
    ["24h", m?.growth_24h_pct, 0], ["7d", m?.growth_7d_pct, 7], ["15d", m?.growth_15d_pct, 15], ["30d", m?.growth_30d_pct, 30], ["Since first seen", m?.growth_since_first_seen_pct, 0],
  ] as const;

  return (
    <main className="page">
      <Link href="/" style={{ fontSize: 14, fontWeight: 600, textDecoration: "none", alignSelf: "flex-start", minHeight: 32, display: "inline-flex", alignItems: "center" }}>← Back to Rising now</Link>

      <section className="card" style={{ padding: 24, display: "flex", flexWrap: "wrap", gap: 20, alignItems: "center" }}>
        <GameIcon id={id} name={g.name} url={g.icon_url} size="lg" />
        <div style={{ flex: "999 1 420px", minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
          <h1 style={{ fontSize: 30 }}>{g.name}</h1>
          <p className="small" style={{ margin: 0 }}>
            {g.genre ?? "Unknown genre"} · by {g.creator_name ?? "unknown"} ({g.creator_type === "Group" ? "group" : "solo"}) · created {createdLabel(m?.days_since_created)} ago
            {g.max_players ? ` · up to ${g.max_players} players per server` : ""}
          </p>
          <div className="row" style={{ gap: 8 }}>
            {g.status === "aged_out" && <span className="badge b-flat">No longer tracked (stopped growing past day 60)</span>}
            {m?.late_bloomer && <span className="badge b-late">Late bloomer</span>}
            {(m?.chart_count_now ?? 0) > 0 && <span className="badge b-up">On {m!.chart_count_now} chart{m!.chart_count_now > 1 ? "s" : ""} now</span>}
            {m?.on_top_earning && <span className="badge b-earn">Top Earning</span>}
            {(m?.formats ?? []).map((f: string) => <span key={f} className="badge b-fmt">{f}</span>)}
          </div>
          <TagEditor id={id} tags={g.live_tags ?? []} allTags={allTags.map((t) => t.name)} effort={g.build_effort ?? null} />
        </div>
        <div className="row" style={{ flex: "1 1 260px", justifyContent: "flex-end" }}>
          <a className="btn" href={robloxUrl(g.root_place_id)} target="_blank" rel="noopener noreferrer">Open on Roblox ↗</a>
          <PinButton id={id} pinned={g.status === "pinned"} />
        </div>
      </section>

      <div className="kpis">
        {kpis.map((k) => (
          <div key={k.label} className="kpi">
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)" }}><Tip label={k.label} tip={k.tip} align="l" /></span>
            <span className="kpi-v" style={{ color: k.color }}>{k.value}</span>
            <span className="tiny">{k.note}</span>
          </div>
        ))}
      </div>

      <section className="card" style={{ padding: "20px 24px 16px", display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="row between">
          <div>
            <h2 style={{ fontSize: 17 }}>CCU over time</h2>
            <p className="small" style={{ margin: "4px 0 0" }}>Hourly snapshots. Markers show when an update shipped or the name, icon or thumbnail changed.</p>
          </div>
          <div role="group" aria-label="Time range" className="seg">
            {(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((k) => (
              <Link key={k} href={`/game/${id}?range=${k}`} aria-current={range === k ? "true" : undefined}
                style={{ height: 40, padding: "0 16px", display: "inline-flex", alignItems: "center", fontSize: 13, fontWeight: 600, textDecoration: "none", borderLeft: k === "24h" ? 0 : "1px solid var(--input)",
                  background: range === k ? "var(--accent-soft)" : "var(--surface)", color: range === k ? "var(--accent-ink)" : "var(--text-2)" }}>
                {k === "24h" ? "24 hours" : k === "7d" ? "7 days" : "30 days"}
              </Link>
            ))}
          </div>
        </div>
        <LineChart series={[{ name: "CCU", color: "#2563EB", pts: ccuPts }]} markers={markers} from={from} to={now} ariaLabel={`CCU over the last ${range}`} />
        <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
          {growths.map(([label, v, minDays]) => {
            const young = minDays > 0 && (m?.days_since_created ?? 0) < minDays;
            return (
              <div key={label} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 2 }}>
                <span className="small">Growth · {label}</span>
                <strong style={{ color: young ? "var(--faint)" : signColor(v) }}>{young ? "— too young" : v == null ? "— building history" : signedPct(v)}</strong>
              </div>
            );
          })}
        </div>
        <div className="row small" style={{ gap: 16, borderTop: "1px solid var(--border-soft)", paddingTop: 12 }}>
          <span>Post-update lift: <strong style={{ color: signColor(m?.post_update_lift_pct) }}>{m?.post_update_lift_pct == null ? "needs 48h around an update" : signedPct(m.post_update_lift_pct)}</strong></span>
          <span>Updates in the last 30 days: <strong>{m?.updates_30d ?? 0}</strong></span>
          <span>Days to 1,000 CCU: <strong>{days(m?.days_to_1k, m?.days_to_1k_upper)}</strong></span>
          <span>Days to first chart: <strong>{days(m?.days_to_first_chart, m?.days_to_first_chart_upper)}</strong></span>
        </div>
      </section>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 16 }}>
        <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h2 style={{ fontSize: 16 }}>Visits per day</h2>
          <Bars items={visitsBars} ariaLabel="Visits per day" />
        </section>
        <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="row between"><h2 style={{ fontSize: 16 }}>Favorites per 1,000 visits</h2><strong className="small">{num(m?.favorites_per_1k_visits)}</strong></div>
          <LineChart series={[{ name: "Favs / 1k", color: "#2563EB", pts: favPts }]} height={150} yLabel={(v) => v.toFixed(1)} from={now - 15 * 86_400_000} to={now} ariaLabel="Favorites per 1,000 visits over 15 days" />
        </section>
        <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="row between"><h2 style={{ fontSize: 16 }}>Chart rank over time</h2><strong className="small">{m?.best_chart_rank_now ? `#${m.best_chart_rank_now} ${m.best_chart_now}` : "not on a chart"}</strong></div>
          <LineChart series={rankSeries.map((s, i) => ({ name: s.name, color: i ? "#0F766E" : "#2563EB", dashed: i > 0, pts: s.pts }))} invert height={150} from={now - 7 * 86_400_000} to={now} ariaLabel="Chart rank over the last 7 days" />
          <div className="row small">{rankSeries.map((s, i) => <span key={s.name} className="row" style={{ gap: 6 }}><span style={{ width: 14, height: 0, borderTop: `3px ${i ? "dashed" : "solid"} ${i ? "#0F766E" : "#2563EB"}` }} />{s.name}</span>)}</div>
        </section>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))", gap: 16 }}>
        <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div>
            <h2 style={{ fontSize: 16 }}>Badge funnel</h2>
            <p className="small" style={{ margin: "4px 0 0" }}>How far players get, as a share of the welcome badge{welcome ? `. ${compact(welcome.past_day_awarded)} earned it yesterday.` : "."}</p>
          </div>
          {badges.length === 0 && <p className="small">No badges, or not fetched yet (daily).</p>}
          {badges.map((b) => {
            const share = welcome?.awarded_count ? (100 * b.awarded_count) / welcome.awarded_count : 0;
            return (
              <div key={b.name} style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <div className="row between" style={{ fontSize: 13, flexWrap: "nowrap" }}>
                  <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.name}</span>
                  <span className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{int(b.awarded_count)} · <strong style={{ color: "var(--text)" }}>{share.toFixed(1)}%</strong></span>
                </div>
                <div style={{ height: 10, background: "#f2f4f7", borderRadius: 5, overflow: "hidden" }}><div style={{ height: "100%", width: `${share}%`, background: "var(--accent)" }} /></div>
              </div>
            );
          })}
        </section>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="row between"><h2 style={{ fontSize: 16 }}>Game passes</h2>
              <span className="small">{m?.pass_count ? `${m.pass_count} passes · R$${m.pass_min_price} to R$${m.pass_max_price} · median R$${m.pass_median_price}` : "none for sale"}</span></div>
            <div className="row" style={{ gap: 8 }}>
              {passes.filter((p) => p.for_sale).map((p, i) => <span key={i} style={{ fontSize: 13, border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px" }}>{p.name} <strong>{p.price == null ? "" : "R$" + p.price}</strong></span>)}
            </div>
          </section>
          <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="row between"><h2 style={{ fontSize: 16 }}><Tip label="Studio: can a solo developer copy this?" tip={T.studio} align="l" /></h2>
              {m?.creator_other_hits != null && <span className={"badge " + (m.creator_other_hits === 0 && (g.creator_type !== "Group" || (g.group_member_count ?? 0) < 10000) ? "b-earn" : "b-flat")}>
                {m.creator_other_hits === 0 ? "First hit" : `${m.creator_other_hits} earlier hit${m.creator_other_hits > 1 ? "s" : ""}`}</span>}</div>
            <div className="row" style={{ gap: 24 }}>
              <div><div className="small">Group members</div><div className="kpi-v" style={{ fontSize: 22 }}>{g.creator_type === "Group" ? (g.group_member_count == null ? "Checking…" : compact(g.group_member_count)) : "Solo dev"}</div></div>
              <div><div className="small">Their public games</div><div className="kpi-v" style={{ fontSize: 22 }}>{m?.creator_games_count ?? "Checking…"}</div></div>
              <div><div className="small">Their biggest game</div><div style={{ fontSize: 14, fontWeight: 600, maxWidth: 260 }}>{m?.creator_best_game ?? "—"}{m?.creator_best_game_visits ? ` (${compact(m.creator_best_game_visits)} visits)` : ""}</div></div>
            </div>
          </section>
        </div>
      </div>

      <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <h2 style={{ fontSize: 16, marginBottom: 8 }}>Change history</h2>
        {changes.length === 0 && <p className="small">No changes seen yet.</p>}
        {changes.map((c, i) => {
          const kind = c.field === "updated" ? "Update" : c.field[0].toUpperCase() + c.field.slice(1);
          const text = c.field === "updated" ? "Update published" + (c.new_value ? ` (${new Date(c.new_value).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC)` : "")
            : c.field === "name" ? `“${c.old_value}” → “${c.new_value}”`
            : c.field === "icon" ? "New icon uploaded" : c.field === "thumbnail" ? "Thumbnails changed" : "Description edited";
          return (
            <div key={i} className="row" style={{ gap: "6px 16px", padding: "10px 0", borderTop: "1px solid var(--border-soft)", alignItems: "baseline" }}>
              <span className="small num" style={{ width: 130 }}>{new Date(c.ts).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })}</span>
              <span className={"badge " + (c.field === "updated" ? "b-down" : "b-fmt")}>{kind}</span>
              <span style={{ fontSize: 14, flex: "1 1 360px", minWidth: 0 }}>{text}</span>
            </div>
          );
        })}
      </section>
    </main>
  );
}
