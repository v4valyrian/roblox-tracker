"""Roblox keyword search (search-api omni-search). UNDOCUMENTED: keep all parsing here.

Verified 2026-11-26:
  GET https://apis.roblox.com/search-api/omni-search?searchQuery={kw}&sessionId={uuid}&pageType=all
  -> {"searchResults": [{"contentGroupType": "Game", "contents": [{"universeId", "rootPlaceId",
       "name", "playerCount", "contentType": "Game", ...}]}, ...], "nextPageToken": "..."}
  40 games per page; pass `pageToken` for the next page (no overlap between pages).
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime

from .. import config
from ..http import RobloxClient

ENDPOINT = "search"
URL = "https://apis.roblox.com/search-api/omni-search"


@dataclass
class SearchEntry:
    keyword: str
    rank: int
    universe_id: int
    root_place_id: int | None
    name: str | None
    ts: datetime | None = None  # when it was searched, if not this run (Supabase's slow search)


class SearchParseError(Exception):
    pass


def search_keyword(client: RobloxClient, keyword: str, top_n: int = config.SEARCH_TOP_N,
                   max_pages: int = 4) -> list[SearchEntry]:
    session = str(uuid.uuid4())
    entries: list[SearchEntry] = []
    seen: set[int] = set()
    token = None
    for _ in range(max_pages):
        params = {"searchQuery": keyword, "sessionId": session, "pageType": "all"}
        if token:
            params["pageToken"] = token
        # give up fast on 429: on shared IPs (GitHub runners) search is often blocked, and
        # waiting minutes for it would only delay the run
        data = client.get_json(ENDPOINT, URL, params, max_429=2)
        if parse_page(keyword, data, entries, seen, top_n):
            return entries
        token = data.get("nextPageToken")
        if not token:
            break
    return entries


def parse_page(keyword: str, data, entries: list[SearchEntry], seen: set[int],
               top_n: int = config.SEARCH_TOP_N, ts: datetime | None = None) -> bool:
    """Adds one omni-search page's games to `entries`. Returns True once top_n is reached."""
    if not isinstance(data, dict) or "searchResults" not in data:
        raise SearchParseError(f"unexpected omni-search shape for {keyword!r}")
    for group in data.get("searchResults") or []:
        if group.get("contentGroupType") != "Game":
            continue
        for item in group.get("contents") or []:
            if item.get("contentType", "Game") != "Game":
                continue
            uid = item.get("universeId") or item.get("contentId")
            if not uid or int(uid) in seen:
                continue
            seen.add(int(uid))
            entries.append(SearchEntry(keyword, len(entries) + 1, int(uid),
                                       item.get("rootPlaceId"), item.get("name"), ts))
            if len(entries) >= top_n:
                return True
    return False
