"use client";

import { useState, useTransition } from "react";
import { addKeyword, deleteTag, requestTrackByUrl, setFormatHidden, setKeywordActive, setWatched } from "@/app/actions";
import { ago } from "@/lib/format";

export function SettingsForms({
  keywords, formats, tags, requests,
}: {
  keywords: { keyword: string; active: boolean; last_searched_at: string | null }[];
  formats: { format_id: number; label: string; hidden: boolean; watched: boolean; games: number }[];
  tags: { tag_id: number; name: string; watched: boolean; games: number }[];
  requests: { what: string; requested_at: string; processed_at: string | null; result: string | null }[];
}) {
  const [url, setUrl] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [kw, setKw] = useState("");
  const [pending, start] = useTransition();

  return (
    <>
      <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 style={{ fontSize: 17 }}>Track a game</h2>
        <p className="small" style={{ margin: 0 }}>Paste a Roblox game link to track it, whatever its age. The next hourly run picks it up.</p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); start(async () => { setMsg(await requestTrackByUrl(url)); setUrl(""); }); }}>
          <label htmlFor="url" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Roblox game link</label>
          <input id="url" className="inp" style={{ flex: "1 1 360px" }} placeholder="https://www.roblox.com/games/123456789/Game-Name" value={url} onChange={(e) => setUrl(e.target.value)} required />
          <button type="submit" className="btn btn-primary" disabled={pending}>Track it</button>
        </form>
        {msg && <p role="status" style={{ margin: 0, fontSize: 13, color: msg.ok ? "var(--ok)" : "var(--down)" }}>{msg.message}</p>}
        {requests.length > 0 && (
          <div className="small" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {requests.map((r, i) => (
              <span key={i}>{r.what}: {r.processed_at ? r.result : "waiting for the next hourly run"} <span className="tiny">({ago(r.requested_at)})</span></span>
            ))}
          </div>
        )}
      </section>

      <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 style={{ fontSize: 17 }}>Search terms</h2>
        <p className="small" style={{ margin: 0 }}>Discovery searches Roblox for these words (a few each hour) to find new games beyond the charts. Note: Roblox currently blocks search from GitHub, so for now new games come from the charts.</p>
        <div className="row" style={{ gap: 6 }}>
          {keywords.map((k) => (
            <button key={k.keyword} type="button" className="chip" aria-pressed={k.active} title={k.last_searched_at ? "Last searched " + ago(k.last_searched_at) : "Not searched yet"}
              onClick={() => start(() => setKeywordActive(k.keyword, !k.active))} style={{ textDecoration: k.active ? undefined : "line-through" }}>
              {k.keyword}
            </button>
          ))}
        </div>
        <form className="row" onSubmit={(e) => { e.preventDefault(); const k = kw; setKw(""); start(() => addKeyword(k)); }}>
          <label htmlFor="kw" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>New search term</label>
          <input id="kw" className="inp" style={{ width: 260 }} placeholder="e.g. museum, ragdoll" value={kw} onChange={(e) => setKw(e.target.value)} />
          <button type="submit" className="btn" disabled={pending || !kw.trim()}>Add search term</button>
          <span className="tiny">Click a term to switch it off or on.</span>
        </form>
      </section>

      <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 style={{ fontSize: 17 }}>Formats</h2>
        <p className="small" style={{ margin: 0 }}>Found automatically from words repeated in game names. Hide noise (like “World”) so it disappears from Trends and filters.</p>
        <div className="row" style={{ gap: 6 }}>
          {formats.map((f) => (
            <span key={f.format_id} className="chip" style={{ paddingRight: 4, opacity: f.hidden ? 0.6 : 1 }}>
              <span style={{ textDecoration: f.hidden ? "line-through" : undefined }}>{f.label}</span>
              <span className="tiny">{f.games}</span>
              <button type="button" className="sortbtn" style={{ padding: "0 6px", color: "var(--up)", fontSize: 12, fontWeight: 600 }}
                onClick={() => start(() => setFormatHidden(f.format_id, !f.hidden))}>{f.hidden ? "Show" : "Hide"}</button>
            </span>
          ))}
        </div>
      </section>

      <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 style={{ fontSize: 17 }}>Your tags</h2>
        <p className="small" style={{ margin: 0 }}>Add tags on any game’s page. Watched tags notify you when you tag new games with them.</p>
        {tags.length === 0 && <p className="small" style={{ margin: 0 }}>No tags yet.</p>}
        <div className="row" style={{ gap: 6 }}>
          {tags.map((t) => (
            <span key={t.tag_id} className="chip" style={{ paddingRight: 4 }}>
              {t.name} <span className="tiny">{t.games}</span>
              <button type="button" className="sortbtn" style={{ padding: "0 6px", color: t.watched ? "var(--accent)" : "var(--faint)", fontSize: 12, fontWeight: 600 }}
                onClick={() => start(() => setWatched("tag", t.tag_id, !t.watched))}>{t.watched ? "Watching" : "Watch"}</button>
              <button type="button" className="sortbtn" aria-label={"Delete tag " + t.name} style={{ padding: "0 6px", color: "var(--faint)" }}
                onClick={() => confirm(`Delete the tag “${t.name}” from all games?`) && start(() => deleteTag(t.tag_id))}>×</button>
            </span>
          ))}
        </div>
      </section>
    </>
  );
}
