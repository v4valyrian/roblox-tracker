"use client";

import { useState, useTransition } from "react";
import { addTag, removeTag, setEffort, setPinned } from "@/app/actions";

export function PinButton({ id, pinned }: { id: number; pinned: boolean }) {
  const [p, start] = useTransition();
  return (
    <button type="button" className={"btn " + (pinned ? "" : "btn-primary")} disabled={p} onClick={() => start(() => setPinned(id, !pinned))}
      title={pinned ? "Pinned: tracked forever. Click to unpin." : "Pin: keep tracking it past day 60 even if it stops growing"}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 1.5h4l-.5 4 2.5 2.5H3L5.5 5.5zM7 8v5" stroke="currentColor" strokeWidth="1.5" fill={pinned ? "currentColor" : "none"} strokeLinejoin="round" strokeLinecap="round" /></svg>
      {pinned ? "Pinned" : "Pin (keep tracking)"}
    </button>
  );
}

export function TagEditor({ id, tags, allTags, effort }: { id: number; tags: string[]; allTags: string[]; effort: string | null }) {
  const [text, setText] = useState("");
  const [p, start] = useTransition();
  const add = () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    start(() => addTag(id, t));
  };
  return (
    <div className="row" style={{ gap: 8, marginTop: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>Your tags</span>
      {tags.map((t) => (
        <span key={t} className="badge b-tag" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, padding: "3px 4px 3px 8px" }}>
          {t}
          <button type="button" className="sortbtn" aria-label={"Remove tag " + t} onClick={() => start(() => removeTag(id, t))} style={{ padding: "0 4px", color: "var(--tag)" }}>×</button>
        </span>
      ))}
      <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); add(); }}>
        <label htmlFor="newtag" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Add a tag</label>
        <input id="newtag" list="alltags" className="inp-sm" style={{ width: 150 }} placeholder="+ Add tag" value={text} onChange={(e) => setText(e.target.value)} />
        <datalist id="alltags">{allTags.filter((t) => !tags.includes(t)).map((t) => <option key={t} value={t} />)}</datalist>
        {text && <button type="submit" className="btn btn-sm" disabled={p}>Add</button>}
      </form>
      <label htmlFor="effort" style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", marginLeft: 8 }}>Build effort</label>
      <select id="effort" className="inp-sm" style={{ width: 120 }} value={effort ?? ""} onChange={(e) => start(() => setEffort(id, e.target.value))}>
        <option value="">Not set</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
      </select>
    </div>
  );
}
