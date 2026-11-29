"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";
import { deleteView, saveView, setViewNotify } from "@/app/actions";
import { GameIcon } from "./GameIcon";
import { Tip } from "./Tip";
import {
  DEFAULT_VIEW, NUM_METRICS, PERIODS, PRESET_VIEWS, TIPS, growthOf, matches, periodInfo,
  type GameRow, type Period, type Range, type ViewState,
} from "@/lib/metrics";
import { compact, createdLabel, days, fromPeak, fromPeakColor, int, num, pct, signColor, signedPct } from "@/lib/format";

export type SavedView = { id: number; name: string; filters: Partial<ViewState>; notify: boolean };

type Col = {
  key: string;
  label: (p: Period) => string;
  tip: string;
  align?: "l";
  tipAlign?: "l" | "r";
  def: boolean;
  sort?: (r: GameRow, p: Period) => number | string | null;
  cell: (r: GameRow, p: Period) => React.ReactNode;
  hl?: boolean;
};

const T = TIPS();

const COLS: Col[] = [
  {
    key: "game", label: () => "Game", tip: T.game, align: "l", tipAlign: "l", def: true,
    sort: (r) => (r.name || "").toLowerCase(),
    cell: (r) => (
      <Link href={`/game/${r.universe_id}`} style={{ display: "flex", alignItems: "center", gap: 12, textDecoration: "none", color: "inherit" }}>
        <GameIcon id={r.universe_id} name={r.name} url={r.icon_url} />
        <span style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <span className="gname" title={r.name}>{r.name}</span>
          <span style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
            <span className="tiny" style={{ marginRight: 2 }}>{r.genre ?? ""}</span>
            {r.late_bloomer && <span className="badge b-late">Late bloomer</span>}
            {r.formats.slice(0, 2).map((f) => <span key={f} className="badge b-fmt">{f}</span>)}
            {r.tags.slice(0, 2).map((t) => <span key={t} className="badge b-tag">{t}</span>)}
            {r.build_effort && <span className="badge b-tag">{r.build_effort} effort</span>}
          </span>
        </span>
      </Link>
    ),
  },
  { key: "days", label: () => "Created", tip: T.created, def: true, sort: (r) => r.days_since_created, cell: (r) => createdLabel(r.days_since_created) },
  { key: "ccu", label: () => "CCU", tip: T.ccu, def: true, sort: (r) => r.ccu, cell: (r) => <strong>{int(r.ccu)}</strong> },
  {
    key: "growth", label: (p) => "Growth · " + periodInfo(p).short, tip: T.growth, def: true, hl: true,
    sort: (r, p) => growthOf(r, p),
    cell: (r, p) => { const g = growthOf(r, p); return <span style={{ color: signColor(g) }}>{signedPct(g)}</span>; },
  },
  {
    key: "momentum", label: () => "Momentum", tip: T.momentum, def: true,
    sort: (r) => (r.low_data ? null : r.momentum_pct),
    cell: (r) => { const m = r.low_data ? null : r.momentum_pct; return <span style={{ color: signColor(m), fontWeight: 600 }}>{signedPct(m)}</span>; },
  },
  { key: "frompeak", label: () => "From peak", tip: T.frompeak, def: true, sort: (r) => r.from_peak_pct, cell: (r) => <span style={{ color: fromPeakColor(r.from_peak_pct), fontWeight: 600 }}>{fromPeak(r.from_peak_pct)}</span> },
  {
    key: "traffic", label: () => "Traffic", tip: T.traffic, def: true,
    sort: (r) => r.peak_vs_avg,
    cell: (r) => r.traffic ? <span className={"badge b-" + r.traffic} title={`Peak is ${num(r.peak_vs_avg, 1)}× the 24h average`}>{r.traffic[0].toUpperCase() + r.traffic.slice(1)}</span> : "—",
  },
  { key: "likes", label: () => "Likes", tip: T.likes, def: true, sort: (r) => r.like_ratio_pct, cell: (r) => pct(r.like_ratio_pct) },
  { key: "favs", label: () => "Favs / 1k", tip: T.favs, def: true, sort: (r) => r.favorites_per_1k_visits, cell: (r) => num(r.favorites_per_1k_visits) },
  { key: "session", label: () => "Session", tip: T.session, def: true, sort: (r) => r.est_session_min, cell: (r) => (r.est_session_min == null ? "—" : Math.round(r.est_session_min) + " min") },
  { key: "d1k", label: () => "Days to 1k", tip: T.d1k, tipAlign: "r", def: true, sort: (r) => r.days_to_1k, cell: (r) => days(r.days_to_1k, r.days_to_1k_upper) },
  {
    key: "charts", label: () => "Charts", tip: T.charts, align: "l", tipAlign: "r", def: true,
    sort: (r) => r.best_chart_rank_now,
    cell: (r) => r.best_chart_rank_now == null ? <span className="tiny">not on a chart</span> : (
      <span style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <span><strong>#{r.best_chart_rank_now}</strong> <span className="tiny">{r.best_chart_now}</span></span>
        <span style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <span className="tiny">on {r.chart_count_now} chart{r.chart_count_now === 1 ? "" : "s"}</span>
          {r.on_top_earning && <span className="badge b-earn">Top Earning</span>}
        </span>
      </span>
    ),
  },
  {
    key: "studio", label: () => "Studio", tip: T.studio, align: "l", tipAlign: "r", def: true,
    sort: (r) => r.creator_other_hits,
    cell: (r) => (
      <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontWeight: 600 }}>{r.creator_type === "Group" ? (r.group_member_count != null ? compact(r.group_member_count) + " group" : "Group") : "Solo dev"}</span>
        <span className="tiny">{r.creator_other_hits == null ? "checking…" : r.creator_other_hits === 0 ? "first hit" : `${r.creator_other_hits} earlier hit${r.creator_other_hits > 1 ? "s" : ""}`}</span>
      </span>
    ),
  },
  { key: "visits", label: () => "Visits / day", tip: T.visits, def: false, sort: (r) => r.visits_per_day, cell: (r) => compact(r.visits_per_day) },
  { key: "newplayers", label: () => "New players / day", tip: T.newplayers, def: false, sort: (r) => r.new_players_per_day, cell: (r) => compact(r.new_players_per_day) },
  { key: "passes", label: () => "Passes", tip: T.passes, def: false, sort: (r) => r.pass_count, cell: (r) => r.pass_count || "—" },
  { key: "updated", label: () => "Updated", tip: T.updated, tipAlign: "r", def: false, sort: (r) => r.hours_since_update, cell: (r) => (r.hours_since_update == null ? "—" : r.hours_since_update < 48 ? Math.round(r.hours_since_update) + "h ago" : Math.round(r.hours_since_update / 24) + "d ago") },
];

const PAGE = 150;

/** Presets start from the default view (incl. its 100+ CCU floor); saved views carry their own full state. */
function fullView(v: Partial<ViewState>): ViewState {
  return { ...DEFAULT_VIEW, ...v, ranges: { ...DEFAULT_VIEW.ranges, ...(v.ranges ?? {}) }, sort: v.sort ?? DEFAULT_VIEW.sort };
}

export function RisingNow({
  rows, savedViews, genres, formats, tags, initialFormat = "",
}: {
  rows: GameRow[];
  savedViews: SavedView[];
  genres: string[];
  formats: { label: string; games: number }[];
  tags: { label: string; games: number }[];
  initialFormat?: string;
}) {
  const [view, setView] = useState<ViewState>(fullView({ format: initialFormat }));
  const [shown, setShown] = useState(PAGE);
  const [allRanges, setAllRanges] = useState(false);
  const [colsOpen, setColsOpen] = useState(false);
  const [visible, setVisible] = useState<string[]>(COLS.filter((c) => c.def).map((c) => c.key));
  const [saving, setSaving] = useState<null | { name: string; notify: boolean }>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("rt_cols") || "null");
      if (Array.isArray(saved)) setVisible(saved);
    } catch {}
  }, []);
  const toggleCol = (key: string) => {
    const next = visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key];
    setVisible(next);
    localStorage.setItem("rt_cols", JSON.stringify(next));
  };

  const set = (patch: Partial<ViewState>) => { setView((v) => ({ ...v, ...patch })); setShown(PAGE); };
  const setRange = (key: string, side: keyof Range, raw: string) => {
    const n = raw.trim() === "" ? null : Number(raw.replace(/[,\s%]/g, ""));
    setView((v) => ({ ...v, ranges: { ...v.ranges, [key]: { ...v.ranges[key], [side]: Number.isFinite(n as number) ? n : null } } }));
  };

  const filtered = useMemo(() => {
    const out = rows.filter((r) => matches(r, view));
    const col = COLS.find((c) => c.key === view.sort.key) ?? COLS[3];
    const dir = view.sort.dir === "asc" ? 1 : -1;
    out.sort((a, b) => {
      const x = col.sort?.(a, view.period), y = col.sort?.(b, view.period);
      if (x == null && y == null) return (b.ccu ?? 0) - (a.ccu ?? 0);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * dir;
    });
    return out;
  }, [rows, view]);

  const activeKey = JSON.stringify(view);
  const presetActive = PRESET_VIEWS.find((p) => JSON.stringify(fullView({ ...p.view, period: view.period })) === activeKey);
  const savedActive = savedViews.find((s) => JSON.stringify(fullView(s.filters)) === activeKey);
  const nFilters = [view.kind, view.genre, view.format, view.chart, view.traffic, view.studio, view.effort, view.search].filter(Boolean).length
    + Object.values(view.ranges).filter((r) => r.min != null || r.max != null).length;
  const period = periodInfo(view.period);
  const growthEmpty = filtered.filter((r) => growthOf(r, view.period) == null).length;
  const cols = COLS.filter((c) => visible.includes(c.key) || c.key === "game");
  const rangeMetrics = allRanges ? NUM_METRICS : NUM_METRICS.slice(0, 5);

  return (
    <>
      <div className="row between" style={{ alignItems: "flex-end", gap: 16 }}>
        <div>
          <h1>Rising now</h1>
          <p className="sub">Games that are taking off, and whether they’re worth copying. Hover any column name for what it means.</p>
        </div>
        <div className="row">
          <div style={{ position: "relative" }}>
            <button type="button" className="btn" aria-expanded={colsOpen} onClick={() => setColsOpen(!colsOpen)}>Columns</button>
            {colsOpen && (
              <div className="panel" style={{ width: 240, padding: 10 }}>
                {COLS.filter((c) => c.key !== "game").map((c) => (
                  <label key={c.key} className="row" style={{ padding: "6px 4px", fontSize: 14, gap: 8, cursor: "pointer" }}>
                    <input type="checkbox" checked={visible.includes(c.key)} onChange={() => toggleCol(c.key)} />
                    {c.label(view.period)}
                  </label>
                ))}
              </div>
            )}
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setSaving({ name: savedActive?.name ?? "", notify: savedActive?.notify ?? false })}>
            Save view
          </button>
        </div>
      </div>

      {saving && (
        <form
          className="card pad row"
          onSubmit={(e) => { e.preventDefault(); const s = saving; start(async () => { await saveView(s.name, view, s.notify); setSaving(null); }); }}
        >
          <div className="field" style={{ flex: "1 1 260px" }}>
            <label htmlFor="viewname">Name this view</label>
            <input id="viewname" className="inp" autoFocus required value={saving.name} onChange={(e) => setSaving({ ...saving, name: e.target.value })} placeholder="e.g. Ragdoll games under 20 days" />
          </div>
          <label className="row small" style={{ gap: 8, alignSelf: "flex-end", minHeight: 44, cursor: "pointer" }}>
            <input type="checkbox" checked={saving.notify} onChange={(e) => setSaving({ ...saving, notify: e.target.checked })} />
            Notify me when a new game matches
          </label>
          <div className="row" style={{ alignSelf: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setSaving(null)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={pending}>Save</button>
          </div>
        </form>
      )}

      <div className="row" style={{ gap: 8 }}>
        <span className="small" style={{ fontWeight: 600, marginRight: 4 }}>Saved views</span>
        {PRESET_VIEWS.map((p) => (
          <button key={p.id} type="button" className="chip" aria-pressed={presetActive?.id === p.id} onClick={() => setView(fullView({ ...p.view, period: view.period }))}>
            {p.name}
          </button>
        ))}
        {savedViews.map((s) => (
          <span key={s.id} className="chip" aria-pressed={savedActive?.id === s.id} style={{ paddingRight: 4 }}>
            <button type="button" className="sortbtn" onClick={() => setView(fullView(s.filters))}>{s.name}</button>
            <button type="button" className="sortbtn" title={s.notify ? "Notifying you of new matches: click to stop" : "Notify me of new matches"} aria-label={(s.notify ? "Stop notifications for " : "Notify me of new matches for ") + s.name}
              onClick={() => start(() => setViewNotify(s.id, !s.notify))} style={{ padding: "0 4px", color: s.notify ? "var(--accent)" : "var(--faint)" }}>
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 7a4 4 0 018 0v3l1.5 2h-11L4 10zM6.5 14h3" stroke="currentColor" strokeWidth="1.5" fill={s.notify ? "currentColor" : "none"} strokeLinejoin="round" /></svg>
            </button>
            <button type="button" className="sortbtn" aria-label={"Delete view " + s.name} onClick={() => confirm(`Delete the view “${s.name}”?`) && start(() => deleteView(s.id))} style={{ padding: "0 6px", color: "var(--faint)" }}>×</button>
          </span>
        ))}
      </div>

      <section aria-label="Filters" className="card pad" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div className="row" style={{ gap: "12px 16px" }}>
          <span id="period-label" style={{ fontSize: 13, fontWeight: 700 }}>Growth period</span>
          <div role="group" aria-labelledby="period-label" className="seg">
            {PERIODS.map((p) => (
              <button key={p.id} type="button" aria-pressed={view.period === p.id} onClick={() => set({ period: p.id })}>{p.label}</button>
            ))}
          </div>
          <span className="tiny">Sets the Growth column, its sort and its filter. Saved with each view.</span>
        </div>

        <div className="grid-auto">
          <div className="field"><label htmlFor="f-search">Search</label>
            <input id="f-search" className="inp" placeholder="Game or creator" value={view.search} onChange={(e) => set({ search: e.target.value })} /></div>
          <div className="field"><label htmlFor="f-kind">Games</label>
            <select id="f-kind" className="sel" value={view.kind} onChange={(e) => set({ kind: e.target.value as ViewState["kind"] })}>
              <option value="">All tracked</option><option value="new">New games only</option><option value="late">Late bloomers only</option>
            </select></div>
          <div className="field"><label htmlFor="f-genre">Genre</label>
            <select id="f-genre" className="sel" value={view.genre} onChange={(e) => set({ genre: e.target.value })}>
              <option value="">All genres</option>{genres.map((g) => <option key={g} value={g}>{g}</option>)}
            </select></div>
          <div className="field"><label htmlFor="f-format">Format or tag</label>
            <select id="f-format" className="sel" value={view.format} onChange={(e) => set({ format: e.target.value })}>
              <option value="">Any</option>
              {tags.length > 0 && <optgroup label="Your tags">{tags.map((t) => <option key={"t" + t.label} value={"t:" + t.label}>{t.label} ({t.games})</option>)}</optgroup>}
              <optgroup label="Formats">{formats.map((f) => <option key={"f" + f.label} value={"f:" + f.label}>{f.label} ({f.games})</option>)}</optgroup>
            </select></div>
          <div className="field"><label htmlFor="f-chart">On a chart</label>
            <select id="f-chart" className="sel" value={view.chart} onChange={(e) => set({ chart: e.target.value as ViewState["chart"] })}>
              <option value="">Any</option><option value="any">On any chart now</option><option value="up">Up-and-Coming</option><option value="trending">Top Trending</option><option value="earning">Top Earning</option>
            </select></div>
          <div className="field"><label htmlFor="f-traffic">Traffic</label>
            <select id="f-traffic" className="sel" value={view.traffic} onChange={(e) => set({ traffic: e.target.value as ViewState["traffic"] })}>
              <option value="">Any</option><option value="steady">Steady only</option><option value="nospiky">Hide spiky (maybe ads)</option>
            </select></div>
          <div className="field"><label htmlFor="f-studio">Studio</label>
            <select id="f-studio" className="sel" value={view.studio} onChange={(e) => set({ studio: e.target.value as ViewState["studio"] })}>
              <option value="">Any size</option><option value="small">Solo or small (under 1,000 members)</option><option value="big">Big studio (100k+ members)</option>
            </select></div>
          <div className="field"><label htmlFor="f-effort">Build effort (your tag)</label>
            <select id="f-effort" className="sel" value={view.effort} onChange={(e) => set({ effort: e.target.value as ViewState["effort"] })}>
              <option value="">Any</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="unset">Not set yet</option>
            </select></div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12 }}>
          {rangeMetrics.map((m) => {
            const r = view.ranges[m.key] ?? {};
            const on = r.min != null || r.max != null;
            const label = m.key === "growth" ? `Growth % · ${period.short}` : m.label;
            return (
              <fieldset key={m.key} style={{ margin: 0, border: `1px solid ${on ? "#93c5fd" : "var(--border)"}`, background: on ? "#f5f8ff" : "var(--surface)", borderRadius: 10, padding: "8px 12px 10px", minWidth: 0 }}>
                <legend style={{ fontSize: 12, fontWeight: 600, color: "var(--text-2)", padding: "0 4px" }}><Tip label={label} tip={m.tip} align="l" /></legend>
                <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                  <label className="tiny" style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>Min
                    <input className="inp-sm" inputMode="decimal" placeholder="any" value={r.min ?? ""} onChange={(e) => setRange(m.key, "min", e.target.value)} /></label>
                  <label className="tiny" style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>Max
                    <input className="inp-sm" inputMode="decimal" placeholder="any" value={r.max ?? ""} onChange={(e) => setRange(m.key, "max", e.target.value)} /></label>
                </div>
              </fieldset>
            );
          })}
          <button type="button" className="chip chip-dashed" style={{ height: "auto", minHeight: 70, borderRadius: 10, justifyContent: "center" }} onClick={() => setAllRanges(!allRanges)}>
            {allRanges ? "Show fewer metric filters" : `+ Filter on ${NUM_METRICS.length - 5} more metrics`}
          </button>
        </div>
      </section>

      <div className="row between small">
        <span>
          <strong style={{ color: "var(--text)" }}>{filtered.length.toLocaleString("en-US")} games</strong> match
          {nFilters ? ` · ${nFilters} filter${nFilters > 1 ? "s" : ""} on · ` : " · "}
          sorted by {COLS.find((c) => c.key === view.sort.key)?.label(view.period).toLowerCase()}
          {nFilters > 0 && <button type="button" className="sortbtn" style={{ marginLeft: 10, color: "var(--up)", fontWeight: 600 }} onClick={() => setView({ ...DEFAULT_VIEW, ranges: {}, period: view.period, sort: view.sort })}>Clear all filters</button>}
        </span>
        {view.sort.key === "growth" && growthEmpty > 0 && (
          <span>— = not enough history for {period.long} yet ({growthEmpty} games, listed last)</span>
        )}
      </div>

      <div className="tablebox">
        <table className="t" style={{ minWidth: 1100 }}>
          <thead>
            <tr>
              {cols.map((c) => {
                const sorted = view.sort.key === c.key;
                return (
                  <th key={c.key} className={(c.align === "l" ? "l " : "") + (sorted ? "sorted" : "")} aria-sort={sorted ? (view.sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                    <span className="row" style={{ gap: 2, flexWrap: "nowrap", justifyContent: c.align === "l" ? "flex-start" : "flex-end" }}>
                      <Tip label={c.label(view.period)} tip={c.tip} align={c.tipAlign} />
                      {c.sort && (
                        <button type="button" className="sortbtn" aria-label={"Sort by " + c.label(view.period)}
                          onClick={() => set({ sort: { key: c.key, dir: sorted && view.sort.dir === "desc" ? "asc" : "desc" } })}
                          style={{ padding: "4px 2px", color: sorted ? "var(--accent)" : "#98a2b3" }}>
                          {sorted ? (view.sort.dir === "desc" ? "▼" : "▲") : "↕"}
                        </button>
                      )}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, shown).map((r) => (
              <tr key={r.universe_id}>
                {cols.map((c) => (
                  <td key={c.key} className={(c.align === "l" ? "l " : "") + (c.hl ? "hl" : "")}>{c.cell(r, view.period)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && <div className="empty">No games match these filters.</div>}
      </div>
      {filtered.length > shown && (
        <button type="button" className="btn" style={{ alignSelf: "center" }} onClick={() => setShown(shown + PAGE)}>
          Show {Math.min(PAGE, filtered.length - shown)} more
        </button>
      )}
    </>
  );
}
