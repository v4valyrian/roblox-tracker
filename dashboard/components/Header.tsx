import Link from "next/link";
import { q, q1 } from "@/lib/db";
import { ago } from "@/lib/format";
import { Inbox, type Note } from "./Inbox";
import { Nav } from "./Nav";

export async function Header() {
  const [notes, status] = await Promise.all([
    q<Note>(`select id, rule, title, value, ts, seen, universe_id from alerts order by ts desc limit 30`),
    q1<{ last_run: string | null; tracked: number; unread: number }>(
      `select (select max(finished_at) from run_log where job = 'track' and status in ('ok', 'partial')) as last_run,
              (select count(*) from games where status in ('active', 'pinned'))::int as tracked,
              (select count(*) from alerts where not seen)::int as unread`,
    ),
  ]);
  const last = status?.last_run ? new Date(status.last_run) : null;
  const stale = !last || Date.now() - last.getTime() > 2.5 * 3_600_000; // missed 2+ hourly runs
  return (
    <header className="hdr">
      <div className="hdr-in">
        <Link href="/" className="brand">
          <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
            <rect x="1" y="1" width="26" height="26" rx="7" fill="#2563EB" />
            <path d="M7 19l5-6 4 3 5-7" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Roblox Tracker
        </Link>
        <Nav />
        <div className="row" style={{ gap: 14 }}>
          <span className="small row" style={{ gap: 8, color: stale ? "var(--down)" : undefined }} title={last ? last.toISOString() : ""}>
            <span className="dot" style={{ background: stale ? "var(--down)" : "#12B76A" }} aria-hidden="true" />
            {stale ? "No run for a while: check Settings · " : "Last run "}
            {last ? ago(last) : "never"} · {status?.tracked ?? 0} games tracked
          </span>
          <Inbox notes={notes} unread={status?.unread ?? 0} />
        </div>
      </div>
    </header>
  );
}
