"""discover: pull every Chart sort + the keyword search sweep (from here and from Supabase), add games
created in the last 60 days, plus older games rising on Up-and-Coming (late bloomers)."""
from __future__ import annotations

import json
import math
import time
from datetime import datetime, timedelta, timezone

import psycopg

from .. import alerts, config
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

        # --- Search -----------------------------------------------------------------
        # first the slow searches Supabase sent from its own address since the last run
        sb_results, sb_ok, sb_done = _supabase_searches(conn, job)
        sb_tried = len(sb_done)
        # then our own sweep (rotating: stalest keywords first), only when Supabase isn't
        # searching: from GitHub's shared addresses it is almost always blocked anyway
        keywords: list[str] = []
        if not sb_tried:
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
        results.extend(sb_results)
        searched_at = {kw: ts for kw in ok_keywords}
        for s in sb_results:
            searched_at[s.keyword] = max(searched_at.get(s.keyword, s.ts), s.ts)
        for kw in sb_ok:
            searched_at.setdefault(kw, ts)
        ok_keywords = list(dict.fromkeys(ok_keywords + sb_ok))
        if sb_tried and not sb_ok and not last_err:
            last_err = f"all {sb_tried} Supabase searches were blocked or unanswered"
        if keywords or sb_tried:
            healthy = bool(ok_keywords) and bool(results)
            record_endpoint_health(conn, search.ENDPOINT, healthy,
                                   last_err or "search returned 0 games for every keyword")
        job.note(f"search: {len(ok_keywords)} keywords ok ({len(sb_ok)}/{sb_tried} via Supabase, "
                 f"{len(ok_keywords) - len(sb_ok)}/{len(keywords)} from here), {len(results)} results")

        # --- Candidates: first source wins (charts before search) -------------------
        candidates: dict[int, tuple[str, str]] = {}
        for c in charts:
            candidates.setdefault(c.universe_id, ("chart", c.sort_id))
        for s in results:
            candidates.setdefault(s.universe_id, ("search", s.keyword))
        ids = list(candidates)
        if not ids:
            job.error("no candidates from charts or search this run")
            with conn.cursor() as cur:
                _mark_searches_done(cur, sb_done)
            conn.commit()
            _process_track_requests(conn, client, ts, job)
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
            # late bloomers: games on a momentum chart (Up-and-Coming) are added whatever their age
            lb_sort = {}
            for c in charts:
                if c.sort_id in config.LATE_BLOOMER_SORTS:
                    lb_sort.setdefault(c.universe_id, c.sort_id)
            lb_missing: set[int] = set()
            if lb_sort:
                cur.execute("select universe_id from games where universe_id = any(%s)", (list(lb_sort),))
                lb_missing = set(lb_sort) - {r[0] for r in cur.fetchall()}
        to_fetch = [u for u in ids if u not in known or u in retry or u in lb_missing]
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
            known_rows.append((uid, f["root_place_id"], f["name"], f["created_at"], f["genre"], f["genre_l2"]))
            if f["created_at"] and f["created_at"] >= cutoff:
                via, kw = candidates.get(uid, ("search", None))
                new_games.append({**f, "discovered_via": via, "discovered_keyword": kw})
            elif uid in lb_missing:
                new_games.append({**f, "discovered_via": "late_bloomer", "discovered_keyword": lb_sort[uid]})

        with conn.cursor() as cur:
            if known_rows:
                cur.executemany(
                    """insert into known_universes (universe_id, root_place_id, name, created_at, genre, genre_l2)
                       values (%s, %s, %s, %s, %s, %s)
                       on conflict (universe_id) do update set genre = excluded.genre, genre_l2 = excluded.genre_l2""",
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
                # launch speed: first time each tracked game is seen on any chart
                cur.execute(
                    "update games set first_chart_at = %s where first_chart_at is null and universe_id = any(%s)",
                    (ts, chart_ids),
                )
                cur.execute(
                    "update games set status = 'active' where status = 'paused' and universe_id = any(%s)",
                    (chart_ids,),
                )
                if cur.rowcount:
                    job.note(f"{cur.rowcount} paused games back to active (on a chart)")
            # a dropped (aged out) game comes back when it is rising again on a momentum chart
            # (the same charts that keep a game from being dropped: Up-and-Coming, Top Trending,
            # Trending in ...)
            momentum: dict[int, str] = {}
            for c in charts:
                if config.is_momentum_sort(c.sort_id):
                    momentum.setdefault(c.universe_id, c.sort_name or c.sort_id)
            revived: list = []
            if momentum:
                cur.execute(
                    "update games set status = 'active', reactivated_at = %s "
                    "where status = 'aged_out' and universe_id = any(%s) returning universe_id, name",
                    (ts, list(momentum)),
                )
                revived = cur.fetchall()
                if revived:
                    job.note(f"{len(revived)} dropped games back to active (rising again on a trending chart): "
                             + ", ".join(f"{n or u} ({momentum[u]})" for u, n in revived[:20]))

            # positions, with the players and votes the chart payload carries for free
            if charts:
                cur.executemany(
                    "insert into chart_positions (ts, sort_id, sort_name, rank, universe_id, "
                    "player_count, up_votes, down_votes) "
                    "values (%s, %s, %s, %s, %s, %s, %s, %s) on conflict do nothing",
                    [(ts, c.sort_id, c.sort_name, c.rank, c.universe_id, c.player_count, c.up_votes,
                      c.down_votes) for c in charts],
                )
            if results:
                cur.executemany(
                    "insert into search_positions (ts, keyword, rank, universe_id) "
                    "values (%s, %s, %s, %s) on conflict do nothing",
                    [(s.ts or ts, s.keyword, s.rank, s.universe_id) for s in results],
                )
            if searched_at:
                cur.executemany(
                    "update keywords set last_searched_at = greatest(last_searched_at, %s) where keyword = %s",
                    [(t, kw) for kw, t in searched_at.items()],
                )
            _mark_searches_done(cur, sb_done)
        conn.commit()
        if new_games:
            names = ", ".join(f"{g['name']} ({g['universe_id']})" for g in new_games[:15])
            more = f" and {len(new_games) - 15} more" if len(new_games) > 15 else ""
            late = [g for g in new_games if g["discovered_via"] == "late_bloomer"]
            job.note(f"NEW games added: {len(new_games)} ({len(late)} late bloomers): {names}{more}")
            if late:
                alerts.fire(conn, "late_bloomers",
                            ", ".join(g["name"] or str(g["universe_id"]) for g in late[:10])
                            + " showed up on Up-and-Coming and are now tracked.",
                            title=f"{len(late)} older game{'s are' if len(late) > 1 else ' is'} rising again")
        else:
            job.note("no new games this run")
        if revived:
            alerts.fire(conn, "late_bloomers",
                        ", ".join(f"{n or u} ({momentum[u]})" for u, n in revived[:10])
                        + (f" and {len(revived) - 10} more" if len(revived) > 10 else "")
                        + ": back on a trending chart after being dropped, tracked again.",
                        title=f"{len(revived)} dropped game{'s are' if len(revived) > 1 else ' is'} rising again")

        _fill_chart_genres(conn, client, charts, job)
        _process_track_requests(conn, client, ts, job)


def _supabase_searches(conn: psycopg.Connection, job: JobRun) -> tuple[list[search.SearchEntry], list[str], list]:
    """Reads the answers to the searches Supabase sent (db/scheduler.sql, search_trickle).
    Returns (results, keywords that worked, answered requests). The caller marks the answered
    requests done (_mark_searches_done) in the same transaction that saves the results."""
    with conn.cursor() as cur:
        try:
            cur.execute(
                """select r.request_id, r.keyword, r.requested_at, h.status_code, h.content
                   from search_requests r left join net._http_response h on h.id = r.request_id
                   where r.processed_at is null order by r.requested_at""")
            rows = cur.fetchall()
        except psycopg.Error as exc:  # pg_net missing (e.g. a local test database)
            conn.rollback()
            job.note(f"Supabase search not available: {exc}")
            return [], [], []
        results: list[search.SearchEntry] = []
        ok: list[str] = []
        done: list[tuple[int, int | None]] = []
        codes: dict[str, int] = {}
        for rid, kw, at, code, content in rows:
            if code is None and at > datetime.now(timezone.utc) - timedelta(hours=5):
                continue  # no answer yet: read it next run
            done.append((code, rid))
            key = str(code) if code is not None else "no answer"
            codes[key] = codes.get(key, 0) + 1
            if code != 200:
                continue
            try:
                entries: list[search.SearchEntry] = []
                search.parse_page(kw, json.loads(content), entries, set(), ts=at)
            except (TypeError, ValueError, search.SearchParseError) as exc:
                job.error(f"Supabase search {kw!r}: {exc}")
                continue
            results.extend(entries)
            ok.append(kw)
    conn.commit()
    if done:
        job.note("Supabase searches: " + ", ".join(f"{n}x {c}" for c, n in sorted(codes.items())))
    return results, list(dict.fromkeys(ok)), done


def _mark_searches_done(cur, done: list) -> None:
    if done:
        cur.executemany(
            "update search_requests set status_code = coalesce(status_code, %s), processed_at = now() "
            "where request_id = %s", done)


GENRE_LOOKUPS_PER_RUN = 500


def _fill_chart_genres(conn: psycopg.Connection, client: RobloxClient, charts, job: JobRun) -> None:
    """Categories page: make sure every game on a chart has its genre (old games were looked up
    before genres were stored). At most 500 per run, about 10 batched calls."""
    ids = list({c.universe_id for c in charts})
    if not ids:
        return
    with conn.cursor() as cur:
        cur.execute(
            """select k.universe_id from known_universes k
               left join games g using (universe_id)
               where k.universe_id = any(%s) and k.genre is null and g.genre is null
               limit %s""",
            (ids, GENRE_LOOKUPS_PER_RUN),
        )
        missing = [r[0] for r in cur.fetchall()]
    if not missing:
        return
    stats = api.get_games(client, missing)
    rows = []
    for uid, g in stats.items():
        f = game_static_fields(g)
        rows.append((f["genre"] or "Unknown", f["genre_l2"], uid))
    with conn.cursor() as cur:
        cur.executemany("update known_universes set genre = %s, genre_l2 = %s where universe_id = %s", rows)
    conn.commit()
    job.note(f"genres filled for {len(rows)}/{len(missing)} chart games")


def _process_track_requests(conn: psycopg.Connection, client: RobloxClient, ts: datetime, job: JobRun) -> None:
    """"+ Track it" / Pin clicks from the dashboard: add or re-activate those games."""
    # links pasted in Settings carry a place id: turn each into a universe id first
    with conn.cursor() as cur:
        cur.execute("select place_id, pin from track_place_requests where processed_at is null")
        place_reqs = cur.fetchall()
    for place_id, pin in place_reqs:
        try:
            uid = api.place_to_universe(client, place_id)
        except RobloxError:
            uid = None
        with conn.cursor() as cur:
            if uid:
                cur.execute(
                    """insert into track_requests (universe_id, pin) values (%s, %s)
                       on conflict (universe_id) do update set processed_at = null, pin = excluded.pin or track_requests.pin""",
                    (uid, pin),
                )
            cur.execute("update track_place_requests set processed_at = %s, result = %s where place_id = %s",
                        (ts, f"found game {uid}" if uid else "no game found for that link", place_id))
        conn.commit()

    with conn.cursor() as cur:
        cur.execute("select universe_id, pin from track_requests where processed_at is null")
        reqs = dict(cur.fetchall())
        if not reqs:
            return
        cur.execute("select universe_id from games where universe_id = any(%s)", (list(reqs),))
        existing = {r[0] for r in cur.fetchall()}
    missing = [u for u in reqs if u not in existing]
    stats = api.get_games(client, missing) if missing else {}
    cols = ["universe_id", *STATIC_COLUMNS, "discovered_via", "status", "first_seen_at"]
    results = []
    with conn.cursor() as cur:
        for uid, pin in reqs.items():
            if uid in existing:
                cur.execute(
                    """update games set status = case when %s then 'pinned'
                                                      when status in ('aged_out', 'paused') then 'active'
                                                      else status end,
                                        reactivated_at = case when status in ('aged_out', 'paused')
                                                              then %s else reactivated_at end
                       where universe_id = %s""",
                    (pin, ts, uid),
                )
                results.append((ts, "already known: tracking (re)started" + (", pinned" if pin else ""), uid))
            elif uid in stats:
                f = game_static_fields(stats[uid])
                row = {**f, "discovered_via": "manual", "status": "pinned" if pin else "active", "first_seen_at": ts}
                cur.execute(
                    f"insert into games ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))}) "
                    "on conflict (universe_id) do nothing",
                    [row[c] for c in cols],
                )
                cur.execute(
                    "insert into known_universes (universe_id, root_place_id, name, created_at) "
                    "values (%s, %s, %s, %s) on conflict do nothing",
                    (uid, f["root_place_id"], f["name"], f["created_at"]),
                )
                results.append((ts, "added" + (" and pinned" if pin else ""), uid))
            else:
                results.append((ts, "not found on Roblox (deleted or private?)", uid))
        cur.executemany("update track_requests set processed_at = %s, result = %s where universe_id = %s", results)
    conn.commit()
    job.note(f"track requests: {len(results)} processed")
