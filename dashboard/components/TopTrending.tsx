"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { requestTrack } from "@/app/actions";
import { GameIcon } from "./GameIcon";
import { Tip } from "./Tip";
import { createdLabel, int, pct } from "@/lib/format";

export type ChartRow = {
  sort_id: string;
  sort_name: string | null;
  rank: number;
  universe_id: number;
  name: string | null;
  days_since_created: number | null;
  ccu: number | null;
  like_ratio_pct: number | null;
  rank_24h_ago: number | null;
  rank_7d_ago: number | null;
  rank_first_seen: number | null;
  ts_24h: string | null;
  ts_7d: string | null;
  ts_first: string | null;
  tracked: boolean;
  icon_url: string | null;
};

const MAIN = [
  { id: "top-trending", label: "Top Trending" },
  { id: "up-and-coming", label: "Up-and-Coming" },
  { id: "top-playing-now", label: "Top Playing Now" },
  { id: "top-earning", label: "Top Earning" },
];

type Vs = "24h" | "7d" | "first";

function createdPhrase(d: number | null): string {
  if (d == null) return "at an unknown date";
  return d < 90 ? `${Math.round(d)} days ago` : `in ${createdLabel(d)}`;
}

export function TopTrending({ rows, pendingIds }: { rows: ChartRow[]; pendingIds: number[] }) {
  const [sort, setSort] = useState("top-trending");
  const [vs, setVs] = useState<Vs>("24h");
  const [limit, setLimit] = useState(25);
  const [queued, setQueued] = useState<Set<number>>(new Set(pendingIds));
  const [, start] = useTransition();

  const bySort = useMemo(() => {
    const m = new Map<string, ChartRow[]>();
    for (const r of rows) m.set(r.sort_id, [...(m.get(r.sort_id) ?? []), r]);
    return m;
  }, [rows]);
  const others = [...bySort.keys()].filter((s) => !MAIN.some((m) => m.id === s)).sort();
  const list = bySort.get(sort) ?? [];
  const sample = list[0];
  const vsTs = sample ? (vs === "24h" ? sample.ts_24h : vs === "7d" ? sample.ts_7d : sample.ts_first) : null;
  const when = (ts: string) => new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
  // always say which snapshot we compare with: early on, "24h ago" may really be older
  const vsLabel = vsTs ? "the chart on " + when(vsTs) : vs === "24h" ? "24 hours ago" : vs === "7d" ? "7 days ago" : "first data";
  const prevRank = (r: ChartRow) => (vs === "24h" ? r.rank_24h_ago : vs === "7d" ? r.rank_7d_ago : r.rank_first_seen);
  const newCount = (s: string) => (bySort.get(s) ?? []).filter((r) => vsTs && prevRank(r) == null).length;
  const nameOf = (s: string) => bySort.get(s)?.[0]?.sort_name ?? s;

  const track = (id: number) => {
    setQueued(new Set([...queued, id]));
    start(() => requestTrack(id));
  };

  // biggest movers on this chart, for the side panel
  const movers = vsTs
    ? [...list].filter((r) => prevRank(r) != null).sort((a, b) => (prevRank(b)! - b.rank) - (prevRank(a)! - a.rank)).slice(0, 3).filter((r) => prevRank(r)! - r.rank > 0)
    : [];
  const newOnes = vsTs ? list.filter((r) => prevRank(r) == null).slice(0, 3) : [];
  const oldUntracked = list.filter((r) => !r.tracked && (r.days_since_created ?? 0) > 60).slice(0, 3);

  return (
    <>
      <div>
        <h1>Top &amp; Trending now</h1>
        <p className="sub">What Roblox is pushing right now, old games included: waves you could copy quickly.</p>
      </div>

      <div className="row between">
        <div role="tablist" aria-label="Chart" className="row" style={{ gap: 6 }}>
          {MAIN.map((m) => (
            <button key={m.id} type="button" role="tab" aria-selected={sort === m.id} className="chip" aria-pressed={sort === m.id}
              style={{ height: 44, borderRadius: 10, fontWeight: 600 }} onClick={() => { setSort(m.id); setLimit(25); }}>
              {m.label}
              {vsTs && <span className="badge b-flat">{newCount(m.id)} new</span>}
            </button>
          ))}
          <label htmlFor="more" className="lab" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>More charts</label>
          <select id="more" className="sel" value={MAIN.some((m) => m.id === sort) ? "" : sort} onChange={(e) => e.target.value && setSort(e.target.value)}>
            <option value="">Trending in… ({others.length} more charts)</option>
            {others.map((s) => <option key={s} value={s}>{nameOf(s)}</option>)}
          </select>
        </div>
        <div className="row small" style={{ gap: 8 }}>
          <label htmlFor="vs" style={{ fontWeight: 600 }}>Rank change vs</label>
          <select id="vs" className="sel" style={{ height: 40 }} value={vs} onChange={(e) => setVs(e.target.value as Vs)}>
            <option value="24h">24 hours ago</option><option value="7d">7 days ago</option><option value="first">first data</option>
          </select>
        </div>
      </div>

      <div className="row" style={{ alignItems: "flex-start", gap: 18 }}>
        <div className="tablebox" style={{ flex: "999 1 820px", minWidth: 0 }}>
          <table className="t" style={{ minWidth: 760 }}>
            <caption style={{ textAlign: "left", padding: "14px 16px 6px", fontSize: 13, color: "var(--muted)" }}>
              {nameOf(sort)}: {list.length} games · rank change vs {vsTs ? vsLabel : vsLabel + " (no chart data that far back yet)"}
            </caption>
            <thead>
              <tr>
                <th style={{ width: 60 }}><Tip label="Rank" tip="Position on this Roblox chart right now." align="l" /></th>
                <th className="l"><Tip label="Change" tip="How many places it moved since the time you picked. ▲ = climbed, ▼ = dropped, NEW = wasn’t on this chart then." align="l" /></th>
                <th className="l"><Tip label="Game" tip="Old games show here too, because these are Roblox’s own charts." align="l" /></th>
                <th><Tip label="CCU" tip="Concurrent users: how many people are playing the game right now." /></th>
                <th><Tip label="Likes" tip="Share of votes that are likes: likes ÷ (likes + dislikes)." /></th>
                <th><Tip label="Created" tip="When the game was created in Roblox Studio. Roblox doesn’t publish a release date, so the real release may be later." align="r" /></th>
                <th className="l"><Tip label="In your tracker" tip="Whether the tracker follows this game every hour. “+ Track it” adds it on the next hourly run." align="r" /></th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, limit).map((r) => {
                const prev = prevRank(r);
                const change = !vsTs ? null : prev == null ? { t: "NEW", c: "b-new" } : prev > r.rank ? { t: "▲ " + (prev - r.rank), c: "b-up" } : prev < r.rank ? { t: "▼ " + (r.rank - prev), c: "b-down" } : { t: "=", c: "b-flat" };
                return (
                  <tr key={r.universe_id}>
                    <td style={{ font: "700 16px var(--font-head)" }}>{r.rank}</td>
                    <td className="l">{change ? <span className={"badge " + change.c}>{change.t}</span> : "—"}</td>
                    <td className="l">
                      <span className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                        <GameIcon id={r.universe_id} name={r.name ?? "?"} url={r.icon_url} size="sm" />
                        {r.tracked ? (
                          <Link href={`/game/${r.universe_id}`} className="gname" style={{ color: "var(--text)", textDecoration: "none" }}>{r.name}</Link>
                        ) : (
                          <span className="gname">{r.name}</span>
                        )}
                      </span>
                    </td>
                    <td><strong>{int(r.ccu)}</strong></td>
                    <td>{pct(r.like_ratio_pct)}</td>
                    <td style={{ color: (r.days_since_created ?? 0) > 60 ? "var(--muted)" : undefined }}>{createdLabel(r.days_since_created)}</td>
                    <td className="l">
                      {r.tracked ? (
                        <Link href={`/game/${r.universe_id}`} className="badge b-earn" style={{ textDecoration: "none" }}>Tracked · open</Link>
                      ) : queued.has(r.universe_id) ? (
                        <span className="badge b-flat">Queued: next hourly run</span>
                      ) : (
                        <button type="button" className="btn btn-sm" onClick={() => track(r.universe_id)}>+ Track it</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {list.length > limit && (
            <div style={{ padding: 12, textAlign: "center" }}>
              <button type="button" className="btn btn-sm" onClick={() => setLimit(limit + 25)}>Show more ({list.length - limit} left)</button>
            </div>
          )}
        </div>

        <aside style={{ flex: "1 1 300px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
          <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h2 style={{ fontSize: 15 }}>Worth a look on {nameOf(sort)}</h2>
            {movers.map((r) => (
              <div key={"m" + r.universe_id} style={{ borderTop: "1px solid var(--border-soft)", paddingTop: 10 }}>
                <strong style={{ fontSize: 14 }}>{r.name} · ▲ {prevRank(r)! - r.rank} places</strong>
                <div className="small">From #{prevRank(r)} to #{r.rank} · {int(r.ccu)} CCU · created {createdPhrase(r.days_since_created)}</div>
              </div>
            ))}
            {newOnes.map((r) => (
              <div key={"n" + r.universe_id} style={{ borderTop: "1px solid var(--border-soft)", paddingTop: 10 }}>
                <strong style={{ fontSize: 14 }}>{r.name} · new here</strong>
                <div className="small">Now #{r.rank} with {int(r.ccu)} CCU</div>
              </div>
            ))}
            {oldUntracked.map((r) => (
              <div key={"o" + r.universe_id} style={{ borderTop: "1px solid var(--border-soft)", paddingTop: 10 }}>
                <strong style={{ fontSize: 14 }}>{r.name}</strong>
                <div className="small">#{r.rank} with {int(r.ccu)} CCU, created {createdPhrase(r.days_since_created)}: too old for the tracker, so only this page shows it.</div>
                {!queued.has(r.universe_id) && <button type="button" className="btn btn-sm btn-primary" style={{ marginTop: 6 }} onClick={() => track(r.universe_id)}>+ Track it</button>}
              </div>
            ))}
            {!movers.length && !newOnes.length && !oldUntracked.length && <p className="small" style={{ margin: 0 }}>Nothing stands out yet. Movers show up once there’s a day of chart history.</p>}
          </section>
          <p className="tiny" style={{ margin: 0, lineHeight: 1.5 }}>
            Ranks, CCU and likes come from Roblox’s chart lists every hour, so old games you don’t track still show here.
          </p>
        </aside>
      </div>
    </>
  );
}
