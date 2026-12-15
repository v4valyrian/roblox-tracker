"""Documented Roblox endpoints (games, votes, badges, servers, thumbnails, groups, places)."""
from __future__ import annotations

import logging
from typing import Any, Iterable, Iterator

from .. import config
from ..http import RobloxClient, RobloxError

log = logging.getLogger("tracker.api")


def chunks(items: list, size: int = config.BATCH_SIZE) -> Iterator[list]:
    for i in range(0, len(items), size):
        yield items[i : i + size]


def get_games(client: RobloxClient, universe_ids: Iterable[int]) -> dict[int, dict[str, Any]]:
    """Core stats, batched 50 per call. Failed batches are skipped (and logged by the client)."""
    out: dict[int, dict[str, Any]] = {}
    for batch in chunks(sorted(set(universe_ids))):
        try:
            data = client.get_json(
                "games", "https://games.roblox.com/v1/games",
                {"universeIds": ",".join(map(str, batch))}, cost=len(batch),
            )
        except RobloxError:
            continue
        for g in data.get("data") or []:
            if g.get("id"):
                out[int(g["id"])] = g
    return out


def is_removed(client: RobloxClient, universe_id: int) -> bool:
    """True when Roblox has taken a game down. Batched lookups silently leave such games out;
    asked alone, Roblox answers with a placeholder (id 0, "[TITLE UNAVAILABLE]", content restricted)."""
    data = client.get_json("games", "https://games.roblox.com/v1/games", {"universeIds": str(universe_id)})
    items = data.get("data") or []
    if not items:
        return True
    g = items[0]
    return g.get("id") in (0, None) or (g.get("isContentRestricted") and g.get("name") == "[TITLE UNAVAILABLE]")


def get_votes(client: RobloxClient, universe_ids: Iterable[int]) -> dict[int, tuple[int, int]]:
    out: dict[int, tuple[int, int]] = {}
    for batch in chunks(sorted(set(universe_ids))):
        try:
            data = client.get_json(
                "votes", "https://games.roblox.com/v1/games/votes",
                {"universeIds": ",".join(map(str, batch))},
            )
        except RobloxError:
            continue
        for v in data.get("data") or []:
            if v.get("id") is not None:
                out[int(v["id"])] = (v.get("upVotes"), v.get("downVotes"))
    return out


def get_badges(client: RobloxClient, universe_id: int, max_pages: int = 3) -> list[dict[str, Any]]:
    """All badges for a game (Asc by creation, so the welcome badge is usually first)."""
    badges: list[dict[str, Any]] = []
    cursor = None
    for _ in range(max_pages):
        params: dict[str, Any] = {"limit": 100, "sortOrder": "Asc"}
        if cursor:
            params["cursor"] = cursor
        data = client.get_json(
            "badges", f"https://badges.roblox.com/v1/universes/{universe_id}/badges", params
        )
        badges.extend(data.get("data") or [])
        cursor = data.get("nextPageCursor")
        if not cursor:
            break
    return badges


def get_servers_page1(client: RobloxClient, root_place_id: int) -> tuple[list[dict[str, Any]], bool]:
    """Public servers, first page only. Returns (servers, more_pages_exist)."""
    data = client.get_json(
        "servers", f"https://games.roblox.com/v1/games/{root_place_id}/servers/Public",
        {"limit": 100},
    )
    return data.get("data") or [], bool(data.get("nextPageCursor"))


def get_icons(client: RobloxClient, universe_ids: Iterable[int]) -> dict[int, str]:
    out: dict[int, str] = {}
    for batch in chunks(sorted(set(universe_ids))):
        try:
            data = client.get_json(
                "thumbnails", "https://thumbnails.roblox.com/v1/games/icons",
                {"universeIds": ",".join(map(str, batch)), "size": "150x150", "format": "Png"},
            )
        except RobloxError:
            continue
        for item in data.get("data") or []:
            if item.get("state") == "Completed" and item.get("imageUrl"):
                out[int(item["targetId"])] = item["imageUrl"]
    return out


def get_thumbnails(client: RobloxClient, universe_ids: Iterable[int]) -> dict[int, list[dict[str, Any]]]:
    """Per game: list of {targetId, imageUrl} in display order."""
    out: dict[int, list[dict[str, Any]]] = {}
    for batch in chunks(sorted(set(universe_ids))):
        try:
            data = client.get_json(
                "thumbnails", "https://thumbnails.roblox.com/v1/games/multiget/thumbnails",
                {"universeIds": ",".join(map(str, batch)), "size": "768x432", "format": "Png",
                 "countPerUniverse": 10},
            )
        except RobloxError:
            continue
        for item in data.get("data") or []:
            thumbs = [t for t in item.get("thumbnails") or [] if t.get("state") == "Completed"]
            if item.get("universeId") and thumbs:
                out[int(item["universeId"])] = thumbs
    return out


def get_group_member_count(client: RobloxClient, group_id: int) -> int | None:
    data = client.get_json("groups", f"https://groups.roblox.com/v1/groups/{group_id}", max_429=1)
    return data.get("memberCount")


def get_creator_games(client: RobloxClient, creator_id: int, creator_type: str,
                      max_pages: int = 3) -> list[dict[str, Any]]:
    """A creator's public games: {id, name, created, placeVisits, ...}. Verified 2026-11-28."""
    kind = "groups" if creator_type == "Group" else "users"
    games: list[dict[str, Any]] = []
    cursor = None
    for _ in range(max_pages):
        params: dict[str, Any] = {"accessFilter": "Public", "limit": 50, "sortOrder": "Desc"}
        if cursor:
            params["cursor"] = cursor
        data = client.get_json("creator_games", f"https://games.roblox.com/v2/{kind}/{creator_id}/games", params)
        games.extend(data.get("data") or [])
        cursor = data.get("nextPageCursor")
        if not cursor:
            break
    return games


def place_to_universe(client: RobloxClient, place_id: int) -> int | None:
    data = client.get_json("places", f"https://apis.roblox.com/universes/v1/places/{place_id}/universe")
    return data.get("universeId")
