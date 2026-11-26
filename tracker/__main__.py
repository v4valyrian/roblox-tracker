"""Command line entry points.

    python -m tracker init-db        create / upgrade tables and the metrics view
    python -m tracker hourly         discover + track + refresh metrics (the free-phase hourly workflow)
    python -m tracker discover
    python -m tracker track
    python -m tracker enrich-6h
    python -m tracker enrich-daily
    python -m tracker maintain
    python -m tracker daily          enrich-daily + maintain (the free-phase daily workflow)
    python -m tracker add-game <roblox game URL | place id | universe id> [--pin]
    python -m tracker status         recent runs, counts, database size
"""
from __future__ import annotations

import argparse
import logging
import re
import sys

from . import config, db
from .http import RobloxClient, RobloxError
from .jobs import discover, enrich_6h, enrich_daily, maintain, track
from .roblox import api

log = logging.getLogger("tracker")


def cmd_init_db(conn) -> None:
    db.apply_sql_file(conn, config.ROOT / "db" / "schema.sql")
    db.apply_sql_file(conn, config.ROOT / "db" / "views.sql")
    print("schema and v_game_metrics are ready")


def _refresh(conn) -> None:
    try:
        db.refresh_metrics(conn)
    except Exception as exc:
        conn.rollback()
        log.error("metrics refresh failed: %s", exc)


def cmd_hourly(conn) -> int:
    ts = db.utcnow()
    failed = 0
    with RobloxClient() as client:
        for job in (discover, track):  # track runs even if discover failed
            try:
                job.run(conn, client, ts)
            except Exception:
                failed += 1
    _refresh(conn)
    return 1 if failed else 0


def cmd_single(conn, name: str) -> int:
    ts = db.utcnow()
    with RobloxClient() as client:
        {"discover": discover, "track": track, "enrich-6h": enrich_6h,
         "enrich-daily": enrich_daily}[name].run(conn, client, ts)
    if name == "track":
        _refresh(conn)
    return 0


def cmd_daily(conn) -> int:
    ts = db.utcnow()
    failed = 0
    with RobloxClient() as client:
        try:
            enrich_daily.run(conn, client, ts)
        except Exception:
            failed += 1
    try:
        maintain.run(conn)
    except Exception:
        failed += 1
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
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
                        stream=sys.stdout)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    p = argparse.ArgumentParser(prog="python -m tracker")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("init-db", "hourly", "discover", "track", "enrich-6h", "enrich-daily",
                 "maintain", "daily", "status"):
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
