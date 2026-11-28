"""run_log rows per job, and consecutive-failure tracking for undocumented endpoints."""
from __future__ import annotations

import logging
import traceback

import psycopg

from . import alerts, config
from .http import RobloxClient

log = logging.getLogger("tracker.runlog")


class JobRun:
    """with JobRun(conn, "track", client) as run: ...; run.note("...")

    Writes a run_log row at start and fills calls / errors / status / notes at the end.
    Exceptions propagate after being logged (status=failed).
    """

    def __init__(self, conn: psycopg.Connection, job: str, client: RobloxClient | None):
        self.conn, self.job, self.client = conn, job, client
        self.notes: list[str] = []
        self.extra_errors = 0
        self.id: int | None = None

    def note(self, text: str) -> None:
        log.info("[%s] %s", self.job, text)
        self.notes.append(text)

    def error(self, text: str) -> None:
        self.extra_errors += 1
        log.warning("[%s] %s", self.job, text)
        if len(self.notes) < 60:
            self.notes.append("ERROR " + text[:300])

    def __enter__(self) -> "JobRun":
        self._calls0 = self.client.stats.calls if self.client else 0
        self._errors0 = self.client.stats.errors if self.client else 0
        self._fail_lines0 = len(self.client.stats.failures) if self.client else 0
        with self.conn.cursor() as cur:
            cur.execute("insert into run_log (job, status) values (%s, 'running') returning id", (self.job,))
            self.id = cur.fetchone()[0]
        self.conn.commit()
        log.info("=== %s started (run_log id %s)", self.job, self.id)
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        if exc is not None:
            self.conn.rollback()
            self.error("job crashed: " + "".join(traceback.format_exception_only(exc_type, exc)).strip())
            log.error("%s", "".join(traceback.format_exception(exc_type, exc, tb)))
        calls = (self.client.stats.calls - self._calls0) if self.client else 0
        http_errors = (self.client.stats.errors - self._errors0) if self.client else 0
        errors = http_errors + self.extra_errors
        if self.client:
            self.notes.extend("HTTP " + l for l in self.client.stats.failures[self._fail_lines0:][:15])
        status = "failed" if exc is not None else ("partial" if errors else "ok")
        with self.conn.cursor() as cur:
            cur.execute(
                "update run_log set finished_at = now(), status = %s, calls = %s, errors = %s, notes = %s "
                "where id = %s",
                (status, calls, errors, "\n".join(self.notes)[:20000], self.id),
            )
        self.conn.commit()
        log.info("=== %s finished: %s, %d calls, %d errors", self.job, status, calls, errors)
        return False


def record_endpoint_health(conn: psycopg.Connection, endpoint: str, ok: bool, error: str = "") -> None:
    """Call once per run for each undocumented endpoint. Alerts after N failed runs in a row."""
    with conn.cursor() as cur:
        if ok:
            cur.execute(
                """insert into endpoint_health (endpoint, consecutive_failures, last_ok_at)
                   values (%s, 0, now())
                   on conflict (endpoint) do update set consecutive_failures = 0, last_ok_at = now()""",
                (endpoint,),
            )
            conn.commit()
            return
        cur.execute(
            """insert into endpoint_health (endpoint, consecutive_failures, last_fail_at, last_error)
               values (%s, 1, now(), %s)
               on conflict (endpoint) do update
                 set consecutive_failures = endpoint_health.consecutive_failures + 1,
                     last_fail_at = now(), last_error = excluded.last_error
               returning consecutive_failures""",
            (endpoint, error[:1000]),
        )
        failures = cur.fetchone()[0]
    conn.commit()
    n = config.ENDPOINT_FAIL_ALERT_RUNS
    # alert when it first reaches N, then once a day (hourly runs) while still broken
    if failures == n or (failures > n and (failures - n) % 24 == 0):
        alerts.fire(conn, "endpoint_failing",
                    f"It has failed {failures} runs in a row. Last error: {error[:300]}",
                    title=f"Tracker: {endpoint} is failing")
