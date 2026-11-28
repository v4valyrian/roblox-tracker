"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { setFormatHidden, setWatched } from "@/app/actions";
import { GameIcon } from "./GameIcon";
import { Tip } from "./Tip";
import { compact, int, num, pct, signColor, signedPct } from "@/lib/format";

export type FormatRow = {
  kind: "format" | "tag" | "genre";
  id: number;
  label: string;
  watched: boolean;
  games: number;
  launches_per_week: number[];
  first_week_start: string;
  first_created: string | null;
  ccu_total: number | null;
  avg_growth_24h_pct: number | null;
  avg_growth_7d_pct: number | null;
  avg_growth_15d_pct: number | null;
  avg_growth_30d_pct: number | null;
  avg_from_peak_pct: number | null;
  avg_like_ratio_pct: number | null;
  avg_favs_per_1k: number | null;
  top_games: string[];
  top_ids: number[];
  wave_stage: string;
};

export type Member = {
  kind: string; id: number; universe_id: number; name: string; ccu: number | null; icon_url: string | null;
  thumbnail_url: string | null; on_top_earning: boolean; days_since_created: number | null; genre: string | null;
};

const STAGES: Record<string, { label: string; cls: string; tip: string }> = {
  new: { label: "Not enough data", cls: "b-flat", tip: "Needs 7 days of history to judge." },
  early: { label: "Early", cls: "b-up", tip: "Few games so far, players rising." },
  growing: { label: "Growing", cls: "b-earn", tip: "More games joining, players still rising." },
  crowded: { label: "Crowded", cls: "b-down", tip: "10+ games already: lots of copies." },
  cooling: { label: "Cooling", cls: "b-flat", tip: "Players falling on average." },
};

type GP = "24h" | "7d" | "15d" | "30d";
const STOP = new Set(["the", "a", "an", "of", "to", "and", "in", "on", "for", "your", "my", "be", "it", "but", "with", "or", "is", "you", "new", "upd", "update", "game", "roblox", "all"]);

export function Trends({ formats, genres, members }: { formats: FormatRow[]; genres: FormatRow[]; members: Member[] }) {
  const [show, setShow] = useState<"formats" | "genres">("formats");
  const [gp, setGp] = useState<GP>("7d");
  const [minGames, setMinGames] = useState(3);
  const [sel, setSel] = useState<string | null>(null);
  const [, start] = useTransition();

  const growth = (f: FormatRow) => (gp === "24h" ? f.avg_growth_24h_pct : gp === "7d" ? f.avg_growth_7d_pct : gp === "15d" ? f.avg_growth_15d_pct : f.avg_growth_30d_pct);
  const rows = useMemo(() => {
    const src = show === "formats" ? formats.filter((f) => f.kind === "tag" || f.games >= minGames) : genres;
    return [...src].sort((a, b) => (Number(b.ccu_total) || 0) - (Number(a.ccu_total) || 0));
  }, [show, formats, genres, minGames]);
  const key = (f: FormatRow) => f.kind + ":" + (f.kind === "genre" ? f.label : f.id);
  const current = rows.find((f) => key(f) === sel) ?? rows[0];
  const curMembers = current
    ? current.kind === "genre"
      ? [] // genre members aren't loaded (use Rising now's genre filter)
      : members.filter((m) => m.kind === current.kind && m.id === current.id).sort((a, b) => (b.ccu ?? 0) - (a.ccu ?? 0))
    : [];

  const words = useMemo(() => {
    const own = new Set((current?.label ?? "").toLowerCase().replace(/[^a-z+1 ]/g, " ").split(/\s+/));
    const counts = new Map<string, number>();
    for (const m of curMembers) {
      const seen = new Set<string>();
      for (const w of m.name.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, " ").match(/[a-z][a-z']+/g) ?? []) {
        if (w.length < 3 || STOP.has(w) || own.has(w) || seen.has(w)) continue;
        seen.add(w);
        counts.set(w, (counts.get(w) ?? 0) + 1);
      }
    }
    return [...counts.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [curMembers, current]);

  const weekLabel = (start: string, i: number) => {
    const d = new Date(start);
    d.setUTCDate(d.getUTCDate() + 7 * i);
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  };

  return (
    <>
      <div className="row between" style={{ alignItems: "flex-end" }}>
        <div>
          <h1>Trends</h1>
          <p className="sub">Formats that several tracked games share: is the wave early, growing or already crowded?</p>
        </div>
      </div>

      <div className="card pad row" style={{ gap: "12px 28px" }}>
        <div className="row"><span id="show-l" style={{ fontSize: 13, fontWeight: 700 }}>Show</span>
          <div role="group" aria-labelledby="show-l" className="seg">
            <button type="button" aria-pressed={show === "formats"} onClick={() => { setShow("formats"); setSel(null); }}>Formats + your tags</button>
            <button type="button" aria-pressed={show === "genres"} onClick={() => { setShow("genres"); setSel(null); }}>Genres</button>
          </div></div>
        <div className="row"><span id="gp-l" style={{ fontSize: 13, fontWeight: 700 }}>Growth period</span>
          <div role="group" aria-labelledby="gp-l" className="seg">
            {(["24h", "7d", "15d", "30d"] as GP[]).map((p) => <button key={p} type="button" aria-pressed={gp === p} onClick={() => setGp(p)}>{p}</button>)}
          </div></div>
        {show === "formats" && (
          <div className="row"><label htmlFor="ming" style={{ fontSize: 13, fontWeight: 700 }}>Min. games</label>
            <select id="ming" className="sel" style={{ height: 40 }} value={minGames} onChange={(e) => setMinGames(Number(e.target.value))}>
              {[3, 4, 5, 8].map((n) => <option key={n} value={n}>{n}</option>)}
            </select></div>
        )}
        <span className="tiny" style={{ flex: "1 1 260px" }}>Formats are found automatically from words repeated in tracked games’ names (purple). Your tags are teal. Hide noisy ones in Settings or below.</span>
      </div>

      <div className="tablebox">
        <table className="t" style={{ minWidth: 1180 }}>
          <thead>
            <tr>
              <th className="l"><Tip label={show === "genres" ? "Genre" : "Format"} tip="A style several tracked games share. Found automatically from repeated words in names (purple), or one of your own tags (teal)." align="l" /></th>
              <th><Tip label="Games" tip="How many tracked games belong to it." /></th>
              <th className="l"><Tip label="Launches / week" tip="How many of its games were created each week, oldest on the left. Dashed = recent weeks still filling in: games are only found once they break out." /></th>
              <th className="l"><Tip label="Wave stage" tip="Early = few games, players rising. Growing = more games joining, still rising. Crowded = 10+ copies already. Cooling = players falling." /></th>
              <th><Tip label="CCU (all games)" tip="Everyone playing any of its games right now, added together." /></th>
              <th className="sorted"><Tip label={"Avg growth · " + gp} tip="Average growth of its games over the period. + = the format as a whole is gaining players." /></th>
              <th><Tip label="Avg from peak" tip="On average, how far its games are below their best moment. Close to 0% = still riding high." /></th>
              <th><Tip label="Avg likes" tip="Average like ratio of its games." align="r" /></th>
              <th><Tip label="Avg favs / 1k" tip="Average favorites per 1,000 visits: how much players love this kind of game." align="r" /></th>
              <th className="l"><Tip label="Top games" tip="Its three games with the most players right now." align="r" /></th>
              {show === "formats" && <th><span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Watch</span></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => {
              const st = STAGES[f.wave_stage] ?? STAGES.new;
              const max = Math.max(4, ...f.launches_per_week);
              const g = growth(f);
              const selected = current && key(f) === key(current);
              return (
                <tr key={key(f)} onClick={() => setSel(key(f))} style={{ cursor: "pointer", background: selected ? "#f5f8ff" : undefined }}>
                  <td className="l">
                    <button type="button" className="sortbtn" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 3 }} onClick={() => setSel(key(f))} aria-pressed={!!selected}>
                      <strong style={{ fontSize: 14 }}>{f.label}</strong>
                      <span style={{ fontSize: 11, fontWeight: 600, color: f.kind === "tag" ? "var(--tag)" : f.kind === "format" ? "var(--fmt)" : "var(--muted)" }}>
                        {f.kind === "tag" ? "Your tag" : f.kind === "format" ? "Auto-detected format" : "Roblox genre"}
                      </span>
                    </button>
                  </td>
                  <td><strong>{f.games}</strong></td>
                  <td className="l">
                    <span role="img" aria-label={"Launches per week: " + f.launches_per_week.join(", ")} style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 30 }}>
                      {f.launches_per_week.map((n, i) => (
                        <span key={i} title={`Week of ${weekLabel(f.first_week_start, i)}: ${n}`} style={{
                          width: 14, height: Math.max(3, Math.round((n / max) * 30)), borderRadius: "3px 3px 0 0", boxSizing: "border-box",
                          background: i >= 3 ? "transparent" : n ? "var(--accent)" : "#eaecf0", border: i >= 3 ? "1.5px dashed #98a2b3" : 0,
                        }} />
                      ))}
                    </span>
                  </td>
                  <td className="l"><span className={"badge " + st.cls} title={st.tip}>{st.label}</span></td>
                  <td><strong>{int(Number(f.ccu_total))}</strong></td>
                  <td className="hl" style={{ color: signColor(g) }}>{signedPct(g)}</td>
                  <td>{f.avg_from_peak_pct == null ? "—" : Math.round(f.avg_from_peak_pct) + "%"}</td>
                  <td>{pct(f.avg_like_ratio_pct)}</td>
                  <td>{num(f.avg_favs_per_1k)}</td>
                  <td className="l">
                    <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                      {f.top_games.map((name, i) => (
                        <span key={i} className="row" style={{ gap: 6, flexWrap: "nowrap", border: "1px solid var(--border)", borderRadius: 8, padding: "3px 8px 3px 3px", maxWidth: 170 }} title={name}>
                          <GameIcon id={f.top_ids[i]} name={name} url={members.find((m) => m.universe_id === f.top_ids[i])?.icon_url} size="sm" />
                          <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis" }}>{name}</span>
                        </span>
                      ))}
                    </span>
                  </td>
                  {show === "formats" && (
                    <td onClick={(e) => e.stopPropagation()}>
                      <button type="button" aria-pressed={f.watched} aria-label={(f.watched ? "Stop watching " : "Watch ") + f.label}
                        title={f.watched ? "Watching: you’ll get a notification when new games join" : "Watch: get a notification when new games join"}
                        onClick={() => start(() => setWatched(f.kind as "format" | "tag", f.id, !f.watched))}
                        className="btn" style={{ width: 40, height: 40, padding: 0, justifyContent: "center", borderColor: f.watched ? "var(--accent)" : undefined, background: f.watched ? "var(--accent-soft)" : undefined }}>
                        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 7a4 4 0 018 0v3l1.5 2h-11L4 10zM6.5 14h3" stroke={f.watched ? "var(--accent)" : "#475467"} strokeWidth="1.5" fill={f.watched ? "var(--accent)" : "none"} strokeLinejoin="round" /></svg>
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty">No formats yet with at least {minGames} games.</div>}
      </div>

      {current && current.kind !== "genre" && (
        <section aria-label={"Wave detail: " + current.label} className="card" style={{ padding: "22px 24px", display: "flex", flexDirection: "column", gap: 18 }}>
          <div className="row between">
            <div>
              <h2 style={{ font: "700 22px var(--font-head)" }}>{current.label}</h2>
              <p className="small" style={{ margin: "4px 0 0" }}>
                {current.games} tracked games
                {current.first_created ? ` · first one created ${new Date(current.first_created).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}
                {" · "}{int(Number(current.ccu_total))} playing right now across all of them
              </p>
            </div>
            <div className="row">
              {current.kind === "format" && (
                <button type="button" className="btn btn-sm" onClick={() => confirm(`Hide “${current.label}”? You can show it again in Settings.`) && start(() => setFormatHidden(current.id, true))}>Hide this format</button>
              )}
              <Link className="btn btn-sm" href={`/?format=${encodeURIComponent((current.kind === "tag" ? "t:" : "f:") + current.label)}`}>See all {current.games} in Rising now →</Link>
            </div>
          </div>
          <div className="row" style={{ alignItems: "flex-start", gap: 24 }}>
            <div style={{ flex: "1 1 360px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
              {words.length > 0 && (
                <div>
                  <h3 style={{ fontSize: 13, color: "var(--text-2)", marginBottom: 8 }}>Other words these games share</h3>
                  <div className="row" style={{ gap: 6 }}>
                    {words.map(([w, n]) => <span key={w} style={{ fontSize: 13, border: "1px solid var(--border)", borderRadius: 8, padding: "5px 10px" }}>{w} <strong>{n}</strong></span>)}
                  </div>
                </div>
              )}
              <div>
                <h3 style={{ fontSize: 13, color: "var(--text-2)", marginBottom: 8 }}>Reading the wave</h3>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6, color: "var(--text-2)" }}>
                  {(() => {
                    const out: string[] = [];
                    const w = current.launches_per_week;
                    const peak = w.slice(0, 3).indexOf(Math.max(...w.slice(0, 3)));
                    if (Math.max(...w) > 0) out.push(`Launches peaked the week of ${weekLabel(current.first_week_start, peak)} (${w[peak]} games)${w[2] < w[peak] ? " and have slowed since" : ""}.`);
                    const total = Number(current.ccu_total) || 0;
                    const top = curMembers[0];
                    if (top && total) out.push(`${top.name} holds ${Math.round(((top.ccu ?? 0) / total) * 100)}% of all players in this format.`);
                    const earning = curMembers.filter((m) => m.on_top_earning);
                    if (earning.length) out.push(`${earning.length} of them ${earning.length > 1 ? "are" : "is"} on Top Earning: ${earning.slice(0, 2).map((m) => m.name).join(", ")}.`);
                    const second = curMembers[1];
                    if (second && (second.ccu ?? 0) > 5000) out.push(`Copies still reach ${compact(second.ccu)}+ CCU, so there’s room for a strong twist.`);
                    if (current.wave_stage === "crowded") out.push("Crowded: a plain copy would compete with many others.");
                    return out.map((t) => <li key={t}>{t}</li>);
                  })()}
                </ul>
              </div>
            </div>
            <div style={{ flex: "1 1 520px", minWidth: 0 }}>
              <h3 style={{ fontSize: 13, color: "var(--text-2)", marginBottom: 8 }}>Their thumbnails, side by side</h3>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
                {curMembers.slice(0, 6).map((m) => (
                  <Link key={m.universe_id} href={`/game/${m.universe_id}`} style={{ display: "flex", flexDirection: "column", gap: 6, textDecoration: "none", color: "var(--text)" }}>
                    {m.thumbnail_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={m.thumbnail_url} alt="" loading="lazy" style={{ width: "100%", aspectRatio: "16 / 9", objectFit: "cover", borderRadius: 10, background: "#eaecf0" }} />
                    ) : (
                      <span style={{ aspectRatio: "16 / 9", borderRadius: 10, background: "#eaecf0" }} />
                    )}
                    <span style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
                    <span className="tiny">{int(m.ccu)} CCU</span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
