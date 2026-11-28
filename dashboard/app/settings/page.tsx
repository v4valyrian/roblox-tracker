import { q } from "@/lib/db";
import { ago } from "@/lib/format";
import { SettingsForms } from "@/components/SettingsForms";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const [keywords, formats, tags, runs, health, requests, size] = await Promise.all([
    q<{ keyword: string; active: boolean; last_searched_at: string | null }>("select keyword, active, last_searched_at from keywords order by keyword"),
    q<{ format_id: number; label: string; hidden: boolean; watched: boolean; games: number }>(
      `select f.format_id::int, f.label, f.hidden, f.watched, count(gf.universe_id)::int as games
       from formats f left join game_formats gf using (format_id) group by 1, 2, 3, 4 having count(gf.universe_id) > 0 or f.hidden
       order by f.hidden desc, games desc`),
    q<{ tag_id: number; name: string; watched: boolean; games: number }>(
      `select t.tag_id::int, t.name, t.watched, count(gt.universe_id)::int as games from tags t left join game_tags gt using (tag_id) group by 1, 2, 3 order by 2`),
    q<{ job: string; started_at: string; status: string; calls: number; errors: number; secs: number | null }>(
      `select job, started_at, status, calls, errors, round(extract(epoch from finished_at - started_at))::int as secs
       from run_log order by started_at desc limit 15`),
    q<{ endpoint: string; consecutive_failures: number; last_ok_at: string | null }>("select endpoint, consecutive_failures, last_ok_at from endpoint_health order by endpoint"),
    q<{ what: string; requested_at: string; processed_at: string | null; result: string | null }>(
      `select 'Game ' || universe_id as what, requested_at, processed_at, result from track_requests
       union all select 'Place ' || place_id, requested_at, processed_at, result from track_place_requests
       order by requested_at desc limit 10`),
    q<{ size: string }>("select pg_size_pretty(pg_database_size(current_database())) as size"),
  ]);
  const ENDPOINT_NAMES: Record<string, string> = { explore: "Charts", search: "Search", game_passes: "Game passes" };

  return (
    <main className="page" style={{ maxWidth: 1100 }}>
      <div>
        <h1>Settings</h1>
        <p className="sub">Track games by link, choose search terms, tidy up formats and tags, and check the tracker is healthy.</p>
      </div>

      <SettingsForms keywords={keywords} formats={formats} tags={tags} requests={requests} />

      <section className="card pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 style={{ fontSize: 17 }}>Tracker health</h2>
        <div className="row small" style={{ gap: 24 }}>
          <span>Database: <strong>{size[0]?.size}</strong> of 500 MB (free plan)</span>
          {health.map((h) => (
            <span key={h.endpoint}>
              {ENDPOINT_NAMES[h.endpoint] ?? h.endpoint}:{" "}
              <strong style={{ color: h.consecutive_failures ? "var(--down)" : "var(--ok)" }}>
                {h.consecutive_failures ? `failing (${h.consecutive_failures} run${h.consecutive_failures > 1 ? "s" : ""} in a row)` : "working"}
              </strong>
              {h.endpoint === "search" && h.consecutive_failures > 0 ? " (normal on GitHub: Roblox blocks search there)" : ""}
            </span>
          ))}
        </div>
        <div className="tablebox">
          <table className="t">
            <thead><tr><th className="l">Job</th><th className="l">Started</th><th className="l">Result</th><th>Roblox calls</th><th>Errors</th><th>Seconds</th></tr></thead>
            <tbody>
              {runs.map((r, i) => (
                <tr key={i}>
                  <td className="l">{r.job}</td>
                  <td className="l">{ago(r.started_at)}</td>
                  <td className="l"><span className={"badge " + (r.status === "ok" ? "b-earn" : r.status === "partial" ? "b-late" : r.status === "running" ? "b-up" : "b-down")}>{r.status}</span></td>
                  <td>{r.calls}</td><td>{r.errors}</td><td>{r.secs ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="tiny" style={{ margin: 0 }}>
          Runs are started every hour by Supabase (pg_cron) using a GitHub token stored in Supabase Vault. If “Last run” at the top turns orange,
          the token has probably expired: replace it with the one-liner at the top of <code>db/scheduler.sql</code>.
        </p>
      </section>
    </main>
  );
}
