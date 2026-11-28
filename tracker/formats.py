"""Format detection: words and phrases repeated across tracked games' names.

A "format" is a word (or two-word phrase) that appears in the names of at least
MIN_FORMAT_GAMES tracked games, e.g. "ragdoll", "throw", "animals". Its label shows where it
usually sits in a name: "Throw …" (start), "… Animals" (end) or "Ragdoll" (anywhere).
Formats you hide stay hidden. Your own tags (tags / game_tags) sit beside formats on the
Trends page. Watched formats and tags post a notification when new games join.
"""
from __future__ import annotations

import logging
import re
from collections import defaultdict

import psycopg

from . import alerts, config

log = logging.getLogger("tracker.formats")

# words that say nothing about a game's style
STOP = {
    "the", "a", "an", "of", "to", "and", "in", "on", "for", "your", "my", "be", "it", "but", "with", "or",
    "is", "you", "me", "we", "our", "at", "by", "from", "up", "out", "into", "can", "get", "just", "only",
    "new", "upd", "update", "updates", "game", "games", "roblox", "beta", "alpha", "release", "test",
    "testing", "all", "ages", "player", "players", "free", "codes", "code", "event", "sale", "huge",
    "x", "v", "vs", "pt", "part", "season", "edition", "official", "version", "ii", "iii",
}
_BRACKETS = re.compile(r"\[[^\]]*\]|\([^)]*\)|【[^】]*】")
_TOKEN = re.compile(r"\+1|[a-z][a-z']*[a-z]|[a-z]")


def _tokens(name: str) -> list[str]:
    return _TOKEN.findall(_BRACKETS.sub(" ", (name or "").lower()))


def _label(phrase: str, positions: list[float]) -> str:
    words = " ".join(w if w == "+1" else w.capitalize() for w in phrase.split())
    avg = sum(positions) / len(positions)
    if avg <= 0.25:
        return f"{words} …"
    if avg >= 0.75:
        return f"… {words}"
    return words


def detect(conn: psycopg.Connection) -> dict:
    with conn.cursor() as cur:
        cur.execute("select universe_id, name from games where status in ('active', 'pinned')")
        games = cur.fetchall()

    # phrase -> {universe ids}, phrase -> relative positions in the name (0 = first word, 1 = last)
    members: dict[str, set[int]] = defaultdict(set)
    positions: dict[str, list[float]] = defaultdict(list)
    for uid, name in games:
        toks = _tokens(name)
        n = len(toks)
        if not n:
            continue
        seen = set()
        for i, t in enumerate(toks):
            if t not in STOP and (len(t) > 2 or t == "+1") and t not in seen:
                seen.add(t)
                members[t].add(uid)
                positions[t].append(i / max(n - 1, 1))
        for i in range(n - 1):
            a, b = toks[i], toks[i + 1]
            if (a in STOP and b in STOP) or len(a) < 2 and a != "+1":
                continue
            p = f"{a} {b}"
            if p not in seen:
                seen.add(p)
                members[p].add(uid)
                positions[p].append(i / max(n - 2, 1))

    keep = {p: m for p, m in members.items() if len(m) >= config.MIN_FORMAT_GAMES}
    # a two-word phrase that only repeats a single word's games adds nothing: keep the word
    for p in [p for p in keep if " " in p]:
        if any(w in keep and keep[p] <= keep[w] for w in p.split()):
            del keep[p]
    # a word whose games are mostly covered by one of its phrases: keep the phrase
    for w in [p for p in keep if " " not in p]:
        for p in [q for q in keep if " " in q and w in q.split()]:
            if len(keep[p]) >= 0.7 * len(keep[w]):
                del keep[w]
                break

    with conn.cursor() as cur:
        for phrase, m in keep.items():
            cur.execute(
                """insert into formats (phrase, label, last_detected_at) values (%s, %s, now())
                   on conflict (phrase) do update set label = excluded.label, last_detected_at = now()""",
                (phrase, _label(phrase, positions[phrase])),
            )
        cur.execute("select format_id, phrase from formats")
        ids = {p: fid for fid, p in cur.fetchall()}
        cur.execute("delete from game_formats")
        cur.executemany(
            "insert into game_formats (universe_id, format_id) values (%s, %s) on conflict do nothing",
            [(uid, ids[p]) for p, m in keep.items() for uid in m],
        )
    conn.commit()
    _watch_alerts(conn)
    log.info("formats: %d detected from %d games", len(keep), len(games))
    return {"formats": len(keep), "games": len(games)}


def _watch_alerts(conn: psycopg.Connection) -> None:
    """Notify when new games join a watched format or tag."""
    with conn.cursor() as cur:
        cur.execute(
            """select 'format', f.format_id, f.label, f.last_alert_count, count(gf.universe_id)
               from formats f left join game_formats gf using (format_id)
               where f.watched and not f.hidden group by 1, 2, 3, 4
               union all
               select 'tag', t.tag_id, t.name, t.last_alert_count, count(gt.universe_id)
               from tags t left join game_tags gt using (tag_id)
               where t.watched group by 1, 2, 3, 4"""
        )
        rows = cur.fetchall()
    for kind, xid, label, last, now_count in rows:
        if last is not None and now_count > last:
            added = now_count - last
            alerts.fire(conn, "format_growing",
                        f"{now_count} games now share this {'format' if kind == 'format' else 'tag'}.",
                        title=f"{added} new game{'s' if added > 1 else ''} joined “{label}”")
        table, key = ("formats", "format_id") if kind == "format" else ("tags", "tag_id")
        with conn.cursor() as cur:
            cur.execute(f"update {table} set last_alert_count = %s where {key} = %s", (now_count, xid))
    conn.commit()
