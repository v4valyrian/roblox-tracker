"""Game passes. UNDOCUMENTED: keep all parsing here.

Verified 2026-11-26:
  GET https://apis.roblox.com/game-passes/v1/universes/{universeId}/game-passes?passView=Full&pageSize=100
  -> {"gamePasses": [{"id", "name", "displayName", "price", "isForSale", ...}], "nextPageToken": ...}
"""
from __future__ import annotations

from typing import Any

from ..http import RobloxClient

ENDPOINT = "game_passes"


def get_game_passes(client: RobloxClient, universe_id: int, max_pages: int = 3) -> list[dict[str, Any]]:
    passes: list[dict[str, Any]] = []
    token = None
    for _ in range(max_pages):
        params: dict[str, Any] = {"passView": "Full", "pageSize": 100}
        if token:
            params["pageToken"] = token
        data = client.get_json(
            ENDPOINT, f"https://apis.roblox.com/game-passes/v1/universes/{universe_id}/game-passes", params
        )
        if not isinstance(data, dict) or "gamePasses" not in data:
            raise ValueError("unexpected game-passes shape")
        passes.extend(data.get("gamePasses") or [])
        token = data.get("nextPageToken")
        if not token:
            break
    return passes
