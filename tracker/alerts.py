"""Alerts: always written to the `alerts` table; also posted to ALERT_WEBHOOK_URL when set."""
from __future__ import annotations

import logging

import httpx
import psycopg

from . import config

log = logging.getLogger("tracker.alerts")


def fire(conn: psycopg.Connection, rule: str, value: str, universe_id: int | None = None) -> None:
    with conn.cursor() as cur:
        cur.execute(
            "insert into alerts (universe_id, rule, value) values (%s, %s, %s)",
            (universe_id, rule, value),
        )
    conn.commit()
    log.warning("ALERT %s: %s", rule, value)
    _post_webhook(f"[Roblox tracker] {rule}: {value}")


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
