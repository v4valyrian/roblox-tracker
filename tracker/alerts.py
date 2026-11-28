"""Notifications for the dashboard's bell inbox (the `alerts` table).

Also posted to ALERT_WEBHOOK_URL when one is set (optional; the dashboard inbox is the main place).
`rule` is the notification's kind, e.g. late_bloomers, new_games, format_growing, endpoint_failing.
"""
from __future__ import annotations

import logging

import httpx
import psycopg

from . import config

log = logging.getLogger("tracker.alerts")


def fire(conn: psycopg.Connection, rule: str, value: str, universe_id: int | None = None,
         title: str | None = None) -> None:
    with conn.cursor() as cur:
        cur.execute(
            "insert into alerts (universe_id, rule, title, value) values (%s, %s, %s, %s)",
            (universe_id, rule, title, value),
        )
    conn.commit()
    log.info("NOTIFY %s: %s %s", rule, title or "", value)
    _post_webhook(f"[Roblox tracker] {title or rule}: {value}")


def _post_webhook(text: str) -> None:
    url = config.ALERT_WEBHOOK_URL
    if not url:
        return
    # Discord takes {"content"}; Telegram's sendMessage URL (with ?chat_id=...) takes {"text"}.
    payload = {"text": text} if "api.telegram.org" in url else {"content": text[:1900]}
    try:
        httpx.post(url, json=payload, timeout=10).raise_for_status()
    except httpx.HTTPError as exc:
        log.warning("webhook post failed: %s", exc)
