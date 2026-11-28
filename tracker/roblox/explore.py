"""Roblox Charts (explore-api). UNDOCUMENTED: keep all parsing for it in this module.

Verified 2026-11-26:
  GET https://apis.roblox.com/explore-api/v1/get-sorts?sessionId={uuid}&device=computer&country=all
  -> {"sorts": [...], "nextSortsPageToken": "..."}; pass it back as `sortsPageToken`.
  Each sort: {"sortId", "sortDisplayName", "contentType": "Games" | "Filters" | "Songs", "games": [...]}
  Each game: {"universeId", "rootPlaceId", "name", "playerCount", "totalUpVotes", "totalDownVotes", ...}
  The games come inline (about 5 pages, ~28 sorts, up to ~100 games each), so the separate
  get-sort-content call is not needed.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass

from .. import config
from ..http import RobloxClient

ENDPOINT = "explore"
URL = "https://apis.roblox.com/explore-api/v1/get-sorts"


@dataclass
class ChartEntry:
    sort_id: str
    sort_name: str
    rank: int
    universe_id: int
    root_place_id: int | None
    name: str | None
    player_count: int | None = None
    up_votes: int | None = None
    down_votes: int | None = None


class ExploreParseError(Exception):
    pass


def fetch_charts(client: RobloxClient, max_pages: int = 12) -> list[ChartEntry]:
    session = str(uuid.uuid4())
    entries: list[ChartEntry] = []
    seen_sorts: set[str] = set()
    token = None
    for _ in range(max_pages):
        params = {"sessionId": session, "device": "computer", "country": "all"}
        if token:
            params["sortsPageToken"] = token
        data = client.get_json(ENDPOINT, URL, params)
        if not isinstance(data, dict) or "sorts" not in data:
            raise ExploreParseError(f"unexpected get-sorts shape: keys={list(data)[:10] if isinstance(data, dict) else type(data)}")
        for sort in data.get("sorts") or []:
            if sort.get("contentType") != "Games":
                continue
            sort_id = sort.get("sortId") or sort.get("id")
            if not sort_id or sort_id in seen_sorts:
                continue
            seen_sorts.add(sort_id)
            name = sort.get("sortDisplayName") or sort_id
            rank = 0
            for game in sort.get("games") or []:
                uid = game.get("universeId")
                if not uid:
                    continue
                rank += 1
                if rank > config.CHART_TOP_N:
                    break
                entries.append(ChartEntry(sort_id, name, rank, int(uid), game.get("rootPlaceId"), game.get("name"),
                                          game.get("playerCount"), game.get("totalUpVotes"),
                                          game.get("totalDownVotes")))
        token = data.get("nextSortsPageToken")
        if not token:
            break
    if not entries:
        raise ExploreParseError("get-sorts returned no games in any sort (parser or endpoint changed?)")
    return entries
