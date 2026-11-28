"""discover: pull every Chart sort + the genre search sweep, add games created in the last 30 days."""
from __future__ import annotations

import math
import time
from datetime import datetime, timedelta

import psycopg

from .. import config
from ..db import STATIC_COLUMNS, game_static_fields
from ..http import RobloxClient, RobloxError
from ..roblox import api, explore, search
from ..runlog import JobRun, record_endpoint_health


def run(conn: psycopg.Connection, client: RobloxClient, ts: datetime) -> None:
    with JobRun(conn, "discover", client) as job:
        # --- Charts -----------------------------------------------------------------
        charts: list[explore.ChartEntry] = []
        try:
            charts = explore.fetch_charts(client)
            record_endpoint_health(conn, explore.ENDPOINT, True)
            job.note(f"charts: {len({c.sort_id for c in charts})} sorts, {len(charts)} entries")
        except (RobloxError, explore.ExploreParseError) as exc:
            job.error(f"charts failed: {exc}")
            record_endpoint_health(conn, explore.ENDPOINT, False, str(exc))

        # --- Search sweep (rotating: stalest keywords first) -----------------------
        with conn.cursor() as cur:
            cur.execute("select count(*) from keywords where active")
            n_active = cur.fetchone()[0]
            per_run = max(1, math.ceil(n_active / max(config.SEARCH_ROTATION_RUNS, 1)))
            cur.execute(
                "select keyword from keywords where active "
                "order by last_searched_at nulls first, keyword limit %s",
                (per_run,),
            )
            keywords = [r[0] for r in cur.fetchall()]
        results: list[search.SearchEntry] = []
        ok_keywords: list[str] = []
        last_err = ""
        started = time.monotonic()
        skipped: list[str] = []
        for i, kw in enumerate(keywords):
            if time.monotonic() - started > config.SEARCH_TIME_BUDGET_S:
                skipped = keywords[i:]
                job.note(f"search time budget ({config.SEARCH_TIME_BUDGET_S}s) used up")
                break
            try:
                found = search.search_keyword(client, kw)
            except (RobloxError, search.SearchParseError) as exc:
                last_err = str(exc)
                job.error(f"search {kw!r} failed: {exc}")
                if isinstance(exc, RobloxError) and exc.status == 429:
                    # this IP is rate limited for search: stop here. Skipped keywords keep
                    # their old last_searched_at, so the next run tries them first.
                    skipped = keywords[i + 1:]
                    break
                continue
            results.extend(found)
            ok_keywords.append(kw)
        if skipped:
            job.note(f"search skipped this run (retried next run): {', '.join(skipped)}")
        if keywords:
            healthy = bool(ok_keywords) and bool(results)
            record_endpoint_health(conn, search.ENDPOINT, healthy,
                                   last_err or "search returned 0 games for every keyword")
        job.note(f"search: {len(ok_keywords)}/{len(keywords)} keywords ok, {len(results)} results")

        # --- Candidates: first source wins (charts before search) -------------------
        candidates: dict[int, tuple[str, str]] = {}
        for c in charts:
            candidates.setdefault(c.universe_id, ("chart", c.sort_id))
        for s in results:
            candidates.setdefault(s.universe_id, ("search", s.keyword))
        ids = list(candidates)
        if not ids:
            job.error("no candidates from charts or search this run")
            return

        with conn.cursor() as cur:
            # never re-fetch games we already know (old ones included) ...
            cur.execute("select universe_id from known_universes where universe_id = any(%s)", (ids,))
            known = {r[0] for r in cur.fetchall()}
            # ... except young ones that somehow never made it into `games`
            cur.execute(
                """select k.universe_id from known_universes k
                   left join games g using (universe_id)
                   where k.universe_id = any(%s) and g.universe_id is null
                     and k.created_at >= now() - make_interval(days => %s)""",
                (ids, config.DISCOVERY_MAX_AGE_DAYS),
            )
            retry = {r[0] for r in cur.fetchall()}
        to_fetch = [u for u in ids if u not in known or u in retry]
        stats = api.get_games(client, to_fetch) if to_fetch else {}
        job.note(f"candidates: {len(ids)} unique, {len(to_fetch)} looked up, {len(stats)} returned")

        cutoff = ts - timedelta(days=config.DISCOVERY_MAX_AGE_DAYS)
        new_games = []
        known_rows = []
        for uid, g in stats.items():
            try:
                f = game_static_fields(g)
            except Exception as exc:  # one bad game never stops the batch
                job.error(f"parse game {uid}: {exc}")
                continue
            known_rows.append((uid, f["root_place_id"], f["name"], f["created_at"]))
            if f["created_at"] and f["created_at"] >= cutoff:
                via, kw = candidates.get(uid, ("search", None))
                new_games.append({**f, "discovered_via": via, "discovered_keyword": kw})

        with conn.cursor() as cur:
            if known_rows:
                cur.executemany(
                    """insert into known_universes (universe_id, root_place_id, name, created_at)
                       values (%s, %s, %s, %s) on conflict (universe_id) do nothing""",
                    known_rows,
                )
            if new_games:
                cols = ["universe_id", *STATIC_COLUMNS, "discovered_via", "discovered_keyword", "first_seen_at"]
                cur.executemany(
                    f"insert into games ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))}) "
                    "on conflict (universe_id) do nothing",
                    [[g[c] for c in cols[:-1]] + [ts] for g in new_games],
                )
            # space saver: a paused game comes back when it shows up on a Chart
            chart_ids = list({c.universe_id for c in charts})
            if chart_ids:
                cur.execute(
                    "update games set status = 'active' where status = 'paused' and universe_id = any(%s)",
                    (chart_ids,),
                )
                if cur.rowcount:
                    job.note(f"{cur.rowcount} paused games back to active (on a chart)")

            # positions
            if charts:
                cur.executemany(
                    "insert into chart_positions (ts, sort_id, sort_name, rank, universe_id) "
                    "values (%s, %s, %s, %s, %s) on conflict do nothing",
                    [(ts, c.sort_id, c.sort_name, c.rank, c.universe_id) for c in charts],
                )
            if results:
                cur.executemany(
                    "insert into search_positions (ts, keyword, rank, universe_id) "
                    "values (%s, %s, %s, %s) on conflict do nothing",
                    [(ts, s.keyword, s.rank, s.universe_id) for s in results],
                )
            if ok_keywords:
                cur.execute("update keywords set last_searched_at = %s where keyword = any(%s)",
                            (ts, ok_keywords))
        conn.commit()
        if new_games:
            names = ", ".join(f"{g['name']} ({g['universe_id']})" for g in new_games[:15])
            more = f" and {len(new_games) - 15} more" if len(new_games) > 15 else ""
            job.note(f"NEW games added: {len(new_games)}: {names}{more}")
        else:
            job.note("no new games this run")
