"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { markAllRead } from "@/app/actions";
import { ago } from "@/lib/format";

export type Note = { id: number; rule: string; title: string | null; value: string | null; ts: string; seen: boolean; universe_id: number | null };

const KIND: Record<string, { label: string; color: string }> = {
  late_bloomers: { label: "Late bloomers", color: "var(--warn)" },
  new_games: { label: "New games", color: "var(--text-2)" },
  format_growing: { label: "Watched format", color: "var(--fmt)" },
  view_match: { label: "Your view", color: "var(--accent-ink)" },
  game_removed: { label: "Taken down", color: "var(--down)" },
  game_restored: { label: "Back online", color: "var(--up)" },
  run_missed: { label: "Tracker", color: "var(--down)" },
  endpoint_failing: { label: "Tracker", color: "var(--muted)" },
  db_size: { label: "Tracker", color: "var(--muted)" },
};

export function Inbox({ notes, unread }: { notes: Note[]; unread: number }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={box} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={`Notifications, ${unread} unread`}
        className="btn"
        style={{ width: 44, padding: 0, justifyContent: "center", position: "relative", background: open ? "var(--accent-soft)" : undefined }}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M5 9a5 5 0 0110 0v3.5l1.5 2.5h-13L5 12.5zM8 17.5h4" stroke="#344054" strokeWidth="1.6" fill="none" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
        {unread > 0 && (
          <span style={{ position: "absolute", top: -6, right: -6, minWidth: 20, height: 20, borderRadius: 10, background: "var(--red)", color: "#fff", font: "700 11px/20px var(--font-body)", textAlign: "center", padding: "0 5px" }}>
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <section aria-label="Notifications" className="panel">
          <div className="row between" style={{ padding: "14px 16px", borderBottom: "1px solid var(--border-soft)" }}>
            <h2 style={{ fontSize: 15 }}>Notifications</h2>
            <button type="button" className="btn btn-sm" disabled={pending || unread === 0} onClick={() => start(() => markAllRead())}>
              Mark all read
            </button>
          </div>
          {notes.length === 0 && <div className="empty">Nothing yet. New late bloomers, daily new-game counts, watched formats and tracker problems show up here.</div>}
          {notes.map((n) => {
            const k = KIND[n.rule] ?? { label: n.rule, color: "var(--muted)" };
            const body = (
              <div style={{ display: "flex", gap: 12, padding: "12px 16px", borderBottom: "1px solid var(--border-soft)", background: n.seen ? undefined : "#f5f8ff" }}>
                <span className="dot" style={{ background: n.seen ? "transparent" : "var(--red)", marginTop: 6, flex: "none" }} aria-hidden="true" />
                <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: k.color, textTransform: "uppercase", letterSpacing: ".04em" }}>{k.label}</span>
                  {n.title && <strong style={{ fontSize: 14, color: "var(--text)" }}>{n.title}</strong>}
                  {n.value && <span style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.45 }}>{n.value}</span>}
                  <span className="tiny">{ago(n.ts)}</span>
                </div>
              </div>
            );
            return n.universe_id ? (
              <Link key={n.id} href={`/game/${n.universe_id}`} style={{ textDecoration: "none", color: "inherit", display: "block" }} onClick={() => setOpen(false)}>
                {body}
              </Link>
            ) : (
              <div key={n.id}>{body}</div>
            );
          })}
        </section>
      )}
    </div>
  );
}
