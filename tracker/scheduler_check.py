"""Did every scheduled run actually happen?

Supabase pg_cron starts each workflow by calling GitHub (db/scheduler.sql) and logs the call in
dispatch_log. Supabase keeps GitHub's answers only 6 hours, so every hourly run copies them over,
then judges each trigger older than 45 minutes:
  ran      GitHub accepted it and a run showed up
  rejected GitHub refused it (e.g. expired token: 401) -> notification
  missed   GitHub accepted it but no run showed up -> notification
  unknown  GitHub's answer had already expired
"""
from __future__ import annotations

import logging

import psycopg

from . import alerts

log = logging.getLogger("tracker.scheduler_check")

JOB_FOR = {"hourly.yml": "track", "enrich-6h.yml": "enrich_6h", "daily.yml": "enrich_daily"}


def run(conn: psycopg.Connection) -> None:
    with conn.cursor() as cur:
        cur.execute("select to_regclass('net._http_response') is not null")
        if not cur.fetchone()[0]:
            return
        cur.execute(
            """update dispatch_log d set status_code = r.status_code, content = left(r.content, 300), checked_at = now()
               from net._http_response r where r.id = d.request_id and d.status_code is null"""
        )
        cur.execute(
            """select request_id, workflow, requested_at, status_code, content from dispatch_log
               where outcome is null and requested_at < now() - interval '45 minutes' order by requested_at"""
        )
        pending = cur.fetchall()
    for rid, workflow, at, code, content in pending:
        job = JOB_FOR.get(workflow, "track")
        with conn.cursor() as cur:
            cur.execute(
                "select 1 from run_log where job = %s and started_at between %s and %s + interval '45 minutes' limit 1",
                (job, at, at),
            )
            ran = cur.fetchone() is not None
        if ran:
            outcome = "ran"
        elif code is None:
            outcome = "unknown"
        elif not 200 <= code < 300:
            outcome = "rejected"
            hint = " The GitHub token has probably expired: replace it (see db/scheduler.sql)." if code in (401, 403) else ""
            alerts.fire(conn, "run_missed", f"GitHub answered {code}: {(content or '')[:150]}.{hint}",
                        title=f"The {at:%d %b %H:%M} UTC {workflow.removesuffix('.yml')} run didn't start")
        else:
            outcome = "missed"
            alerts.fire(conn, "run_missed", "GitHub accepted the trigger but never ran it (a GitHub-side hiccup). "
                        "One missed hour only leaves a small gap; the next run carries on.",
                        title=f"The {at:%d %b %H:%M} UTC {workflow.removesuffix('.yml')} run was skipped by GitHub")
        with conn.cursor() as cur:
            cur.execute("update dispatch_log set outcome = %s where request_id = %s", (outcome, rid))
    with conn.cursor() as cur:
        cur.execute("delete from dispatch_log where requested_at < now() - interval '30 days'")
    conn.commit()
    if pending:
        log.info("scheduler check: %d triggers judged", len(pending))
