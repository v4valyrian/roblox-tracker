"""HTTP client for Roblox's public endpoints: rate limits, retries, 429 handling, call log."""
from __future__ import annotations

import logging
import random
import threading
import time
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

import httpx

from . import config

log = logging.getLogger("tracker.http")

MAX_TRIES = 5
RETRY_STATUSES = {429, 500, 502, 503, 504}

# Token buckets per endpoint, per IP: (burst capacity, refill per minute), in cost units.
# Measured 2026-11-26 (unauthenticated). The x-ratelimit headers claim 300/min; they lie.
#   games    cost = number of universe IDs. Behaves like ~1000 IDs of burst refilling at
#            ~150 IDs/min (3 full batches/min). Batch size doesn't matter, so always batch 50.
#   votes    cost = 1 per call; 15 calls of 50 IDs in 30 s fine
#   servers  ~6 calls/min, see SERVERS_PER_MIN in config
#   passes   40 calls at 3/s fine
#   badges   ~100/min since the Oct 2026 change; spec says throttle to 60
# Kept under what worked so a run rarely trips Roblox's ~60 s block.
DEFAULT_LIMITS: dict[str, tuple[float, float]] = {
    "games": (800, 150),
    "votes": (30, 30),
    "thumbnails": (40, 40),
    "badges": (10, config.BADGE_CALLS_PER_MIN),
    "servers": (config.SERVERS_PER_MIN, config.SERVERS_PER_MIN),
    "game_passes": (30, 90),
    "explore": (30, 30),
    "search": (30, 30),
    "groups": (10, 2),
    "creator_games": (10, 40),
    "places": (20, 20),
}
TRIES_ON_429 = 8  # 429 pauses: 10, 20, 30, 30, 30, 30, 30 s (about 3 min) before giving up


class RobloxError(Exception):
    def __init__(self, endpoint: str, status: int | None, message: str):
        super().__init__(f"{endpoint}: {status} {message}")
        self.endpoint = endpoint
        self.status = status


class RateLimiter:
    """Token bucket (capacity, refill/min) plus a shared pause after a 429."""

    def __init__(self, capacity: float, per_min: float):
        self.capacity = max(1.0, capacity)
        self.rate = max(per_min, 0.1) / 60.0
        self.tokens = self.capacity
        self.updated = time.monotonic()
        self.paused_until = 0.0
        self.lock = threading.Lock()

    def acquire(self, cost: float = 1.0) -> None:
        cost = min(max(cost, 0.0), self.capacity)
        with self.lock:  # threads queue up here, which is what we want
            while True:
                now = time.monotonic()
                if now < self.paused_until:
                    time.sleep(self.paused_until - now)
                    continue
                self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.rate)
                self.updated = now
                if self.tokens >= cost:
                    self.tokens -= cost
                    return
                time.sleep((cost - self.tokens) / self.rate + 0.05)

    def pause(self, seconds: float) -> None:
        """After a 429: hold every caller, and treat the bucket as empty."""
        with self.lock:
            self.paused_until = max(self.paused_until, time.monotonic() + seconds)
            self.tokens = 0.0
            self.updated = time.monotonic() + seconds


@dataclass
class CallStats:
    calls: int = 0
    errors: int = 0
    ok_by_endpoint: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    fail_by_endpoint: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    rate_limited: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    failures: list[str] = field(default_factory=list)  # first N failure lines, for run_log notes


class RobloxClient:
    """One shared client per job run. `endpoint` names select the rate limit and label stats."""

    def __init__(self, limits: dict[str, int] | None = None):
        self.http = httpx.Client(
            headers={"User-Agent": config.USER_AGENT, "Accept": "application/json"},
            timeout=httpx.Timeout(20.0, connect=10.0),
            follow_redirects=True,
        )
        self.stats = CallStats()
        merged = {**DEFAULT_LIMITS, **(limits or {})}
        self._limiters = {name: RateLimiter(cap, rate) for name, (cap, rate) in merged.items()}
        self._lock = threading.Lock()
        self._stats_lock = threading.Lock()

    def close(self) -> None:
        self.http.close()

    def __enter__(self) -> "RobloxClient":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def _limiter(self, endpoint: str) -> RateLimiter:
        with self._lock:
            if endpoint not in self._limiters:
                self._limiters[endpoint] = RateLimiter(20, 30)
            return self._limiters[endpoint]

    def _record_failure(self, endpoint: str, status: int | None, message: str) -> None:
        line = f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ} {endpoint} status={status} {message[:200]}"
        with self._stats_lock:
            self.stats.errors += 1
            self.stats.fail_by_endpoint[endpoint] += 1
            if len(self.stats.failures) < 25:
                self.stats.failures.append(line)
        log.warning("FAILED %s", line)

    def get_json(self, endpoint: str, url: str, params: dict[str, Any] | None = None,
                 cost: float = 1.0, max_429: int = TRIES_ON_429) -> Any:
        """GET with retries.

        Network errors and 5xx: 5 tries, backing off 1, 2, 4, 8 s.
        429: honor retry-after if sent (Roblox usually doesn't), else pause this endpoint for
        10, 20, then 30 s per try, up to 8 tries (~3 min), so a batch outlasts Roblox's block.
        Pass a lower `max_429` for calls that should give up fast (search on shared IPs).
        Other 4xx fail at once.
        """
        limiter = self._limiter(endpoint)
        last_status: int | None = None
        last_msg = ""
        attempt = 0
        hits_429 = 0
        while True:
            limiter.acquire(cost)
            with self._stats_lock:
                self.stats.calls += 1
            retry_after = None
            try:
                resp = self.http.get(url, params=params)
            except httpx.HTTPError as exc:
                last_status, last_msg = None, f"{type(exc).__name__}: {exc}"
            else:
                last_status = resp.status_code
                if resp.status_code == 200:
                    try:
                        data = resp.json()
                    except ValueError:
                        last_msg = "invalid JSON"
                    else:
                        with self._stats_lock:
                            self.stats.ok_by_endpoint[endpoint] += 1
                        return data
                elif resp.status_code not in RETRY_STATUSES:
                    # 400/403/404 etc. will not get better by retrying
                    self._record_failure(endpoint, resp.status_code, f"{url} {resp.text[:150]}")
                    raise RobloxError(endpoint, resp.status_code, resp.text[:200])
                else:
                    last_msg = resp.text[:150]
                    retry_after = resp.headers.get("retry-after")
            if last_status == 429:
                hits_429 += 1
                if hits_429 >= max_429:
                    break
                with self._stats_lock:
                    self.stats.rate_limited[endpoint] += 1
                default = min(10.0 * hits_429, 30.0)
                try:
                    delay = float(retry_after) if retry_after else default
                except ValueError:
                    delay = default
                log.info("429 on %s, pausing it %.0fs", endpoint, delay)
                limiter.pause(min(delay, 90))
            else:
                attempt += 1
                if attempt >= MAX_TRIES:
                    break
                time.sleep(2 ** (attempt - 1) + random.uniform(0, 0.3))
        self._record_failure(endpoint, last_status, f"{url} gave up after retries: {last_msg}")
        raise RobloxError(endpoint, last_status, last_msg)
