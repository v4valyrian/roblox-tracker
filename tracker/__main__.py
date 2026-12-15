"""Command line entry points.

    python -m tracker init-db        create / upgrade tables and the metrics view
    python -m tracker hourly         discover + track + refresh metrics (the free-phase hourly workflow)
    python -m tracker discover
    python -m tracker track
    python -m tracker enrich-6h
    python -m tracker enrich-daily
    python -m tracker recheck        dropped games growing again come back (the daily run does this weekly)
    python -m tracker restored       taken-down games that are back on Roblox (every enrich-6h run does this)
    python -m tracker maintain
    python -m tracker daily          enrich-daily + maintain (the free-phase daily workflow)
    python -m tracker add-game <roblox game URL | place id | universe id> [--pin]
    python -m tracker status         recent runs, counts, database size
"""
from __future__ import annotations

import argparse
import logging
import os
import re
import sys

from . import chart_daily, config, db, formats, scheduler_check, views_notify
from .http import RobloxClient, RobloxError
from .jobs import discover, enrich_6h, enrich_daily, groups, maintain, recheck, restored, track
from .roblox import api

log = logging.getLogger("tracker")


def cmd_init_db(conn) -> None:
    db.apply_sql_file(conn, config.ROOT / "db" / "schema.sql")
    db.apply_sql_file(conn, config.ROOT / "db" / "views.sql")
    print("schema and v_game_metrics are ready")


def cmd_scheduler(conn) -> int:
    """Install / refresh the Supabase pg_cron jobs that start the GitHub workflows."""
    db.apply_sql_file(conn, config.ROOT / "db" / "scheduler.sql")
    with conn.cursor() as cur:
        cur.execute("select jobname, schedule, active from cron.job where jobname like 'tracker-%' order by 1")
        for name, sched, active in cur.fetchall():
            print(f"  {name:<18} {sched:<14} {'active' if active else 'inactive'}")
        cur.execute("select count(*) from vault.secrets where name = 'github_dispatch_token'")
        has_token = cur.fetchone()[0] > 0
    print("GitHub token in Vault:", "yes" if has_token else "NOT YET (see db/scheduler.sql)")
    return 0


def _refresh(conn) -> None:
    try:
        db.refresh_metrics(conn)
    except Exception as exc:
        conn.rollback()
        log.error("metrics refresh failed: %s", exc)


def cmd_hourly(conn) -> int:
    """track first (the core data never waits on discovery), then discover, then a quick
    snapshot of the games discover just added. Exit 1 (red X on GitHub) only if track failed."""
    ts = db.utcnow()
    first_run_id = _last_run_id(conn)
    track_failed = False
    with RobloxClient() as client:
        try:
            track.run(conn, client, ts)
        except Exception:
            track_failed = True
        try:
            discover.run(conn, client, ts)
            track.run(conn, client, ts, only_new=True)
        except Exception:
            pass  # logged in run_log; discovery failing must not fail the hourly data
        try:
            groups.run(conn, client, ts)
        except Exception:
            conn.rollback()  # logged in run_log
    try:
        formats.detect(conn)  # cheap: words shared across game names
    except Exception as exc:
        conn.rollback()
        log.error("format detection failed: %s", exc)
    try:
        chart_daily.rollup(conn, days=1)  # Categories page: today's and yesterday's chart summary
    except Exception as exc:
        conn.rollback()
        log.error("chart daily rollup failed: %s", exc)
    _refresh(conn)
    try:
        views_notify.run(conn)  # saved views with "notify me of new matches"
    except Exception as exc:
        conn.rollback()
        log.error("saved view notifications failed: %s", exc)
    try:
        scheduler_check.run(conn)  # did every scheduled run actually happen?
    except Exception as exc:
        conn.rollback()
        log.error("scheduler check failed: %s", exc)
    _write_github_summary(conn, first_run_id)
    return 1 if track_failed else 0


def _last_run_id(conn) -> int:
    with conn.cursor() as cur:
        cur.execute("select coalesce(max(id), 0) from run_log")
        return cur.fetchone()[0]


def _write_github_summary(conn, after_id: int) -> None:
    """On GitHub Actions, show this run's job results on the run page (Summary tab)."""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    with conn.cursor() as cur:
        cur.execute("select job, status, calls, errors, "
                    "round(extract(epoch from finished_at - started_at)), notes "
                    "from run_log where id > %s order by id", (after_id,))
        rows = cur.fetchall()
        cur.execute("select status, count(*) from games group by 1 order by 1")
        games = ", ".join(f"{n} {s}" for s, n in cur.fetchall())
    icon = {"ok": "✅", "partial": "⚠️", "failed": "❌"}
    lines = [f"### Tracker run: {games} games", "",
             "| Job | Status | Calls | Errors | Seconds |", "| --- | --- | --- | --- | --- |"]
    lines += [f"| {j} | {icon.get(s, '')} {s} | {c} | {e} | {d} |" for j, s, c, e, d, _ in rows]
    for j, _s, _c, _e, _d, notes in rows:
        if notes:
            body = "\n".join(l for l in notes.splitlines() if l.strip())[:3000]
            lines += ["", f"<details><summary>{j} notes</summary>", "", "```", body, "```", "</details>"]
    with open(path, "a", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")


def cmd_single(conn, name: str) -> int:
    ts = db.utcnow()
    first_run_id = _last_run_id(conn)
    try:
        with RobloxClient() as client:
            {"discover": discover, "track": track, "enrich-6h": enrich_6h,
             "enrich-daily": enrich_daily, "recheck": recheck, "restored": restored}[name].run(conn, client, ts)
            if name == "enrich-6h":
                restored.run(conn, client, ts)
        if name == "track":
            _refresh(conn)
    finally:
        _write_github_summary(conn, first_run_id)
    return 0


def cmd_daily(conn) -> int:
    ts = db.utcnow()
    first_run_id = _last_run_id(conn)
    failed = 0
    with RobloxClient() as client:
        try:
            enrich_daily.run(conn, client, ts)
        except Exception:
            failed += 1
        try:
            if recheck.due(conn):  # weekly: dropped games growing again come back
                recheck.run(conn, client, ts)
        except Exception:
            conn.rollback()
            failed += 1
    try:
        maintain.run(conn)
    except Exception:
        failed += 1
    _write_github_summary(conn, first_run_id)
    return 1 if failed else 0


def _resolve_universe(client: RobloxClient, ref: str) -> int:
    """Accepts a roblox.com/games/<placeId>/... URL, a place id or a universe id."""
    m = re.search(r"/games/(\d+)", ref)
    number = int(m.group(1)) if m else int(re.sub(r"\D", "", ref))
    if not m:
        # a bare number may be either: try it as a universe first
        if api.get_games(client, [number]):
            return number
    universe = api.place_to_universe(client, number)
    if not universe:
        raise SystemExit(f"could not find a universe for {ref}")
    return int(universe)


def cmd_add_game(conn, ref: str, pin: bool) -> int:
    with RobloxClient() as client:
        uid = _resolve_universe(client, ref)
        g = api.get_games(client, [uid]).get(uid)
    if not g:
        raise SystemExit(f"Roblox returned nothing for universe {uid}")
    f = db.game_static_fields(g)
    cols = ["universe_id", *db.STATIC_COLUMNS]
    with conn.cursor() as cur:
        cur.execute(
            f"insert into games ({', '.join(cols)}, discovered_via, status) "
            f"values ({', '.join(['%s'] * len(cols))}, 'manual', %s) "
            "on conflict (universe_id) do update set status = excluded.status",
            [f[c] for c in cols] + ["pinned" if pin else "active"],
        )
        cur.execute(
            "insert into known_universes (universe_id, root_place_id, name, created_at) "
            "values (%s, %s, %s, %s) on conflict do nothing",
            (uid, f["root_place_id"], f["name"], f["created_at"]),
        )
    conn.commit()
    print(f"added {f['name']} (universe {uid}){' as pinned' if pin else ''}; it is tracked from the next run")
    return 0


def cmd_status(conn) -> int:
    with conn.cursor() as cur:
        cur.execute("select status, count(*) from games group by 1 order by 1")
        print("games:", ", ".join(f"{s} {n}" for s, n in cur.fetchall()) or "none")
        for table in ("known_universes", "snapshots", "snapshots_daily", "chart_positions",
                      "search_positions", "game_changes", "badge_stats", "game_passes", "server_stats", "alerts"):
            cur.execute(f"select count(*) from {table}")
            print(f"  {table}: {cur.fetchone()[0]}")
        cur.execute("select pg_size_pretty(pg_database_size(current_database()))")
        print("database size:", cur.fetchone()[0])
        cur.execute("select job, started_at, status, calls, errors, "
                    "round(extract(epoch from finished_at - started_at)) "
                    "from run_log order by started_at desc limit 12")
        print("\nrecent runs:")
        for job, started, status, calls, errors, secs in cur.fetchall():
            print(f"  {started:%Y-%m-%d %H:%M} {job:<13} {status or '':<8} {calls:>5} calls "
                  f"{errors:>3} errors {secs or 0:>5}s")
        cur.execute("select endpoint, consecutive_failures, last_ok_at from endpoint_health order by 1")
        rows = cur.fetchall()
        if rows:
            print("\nundocumented endpoints:")
            for ep, fails, ok_at in rows:
                print(f"  {ep:<12} failing runs in a row: {fails}  last ok: {ok_at}")
    return 0


def main(argv: list[str] | None = None) -> int:
    # game names are full of emoji; Windows consoles default to cp1252 and can't print them
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
                        stream=sys.stdout)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    p = argparse.ArgumentParser(prog="python -m tracker")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("init-db", "scheduler", "dashboard-role", "hourly", "discover", "track", "enrich-6h", "enrich-daily",
                 "recheck", "restored", "maintain", "daily", "status"):
        sub.add_parser(name)
    add = sub.add_parser("add-game")
    add.add_argument("ref")
    add.add_argument("--pin", action="store_true")
    args = p.parse_args(argv)

    conn = db.connect()
    try:
        if args.cmd == "init-db":
            cmd_init_db(conn)
            return 0
        if args.cmd == "scheduler":
            return cmd_scheduler(conn)
        if args.cmd == "dashboard-role":
            db.apply_sql_file(conn, config.ROOT / "db" / "dashboard_role.sql")
            print("dashboard_app role and its permissions are ready (set its password in Supabase)")
            return 0
        if args.cmd == "hourly":
            return cmd_hourly(conn)
        if args.cmd == "daily":
            return cmd_daily(conn)
        if args.cmd == "maintain":
            maintain.run(conn)
            return 0
        if args.cmd == "add-game":
            return cmd_add_game(conn, args.ref, args.pin)
        if args.cmd == "status":
            return cmd_status(conn)
        return cmd_single(conn, args.cmd)
    except RobloxError as exc:
        log.error("%s", exc)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
