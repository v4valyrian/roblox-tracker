-- Supabase as the clock: pg_cron starts the GitHub workflows on time, every time.
--
-- GitHub's own `schedule:` trigger is unreliable (on this new repo it skipped every hourly slot),
-- so the workflows only have `workflow_dispatch`, and Supabase calls GitHub's API to start them.
--
-- Needs a GitHub fine-grained token that can only start workflows on this one repo, stored in
-- Supabase Vault under the name 'github_dispatch_token'. You store it yourself in Supabase's
-- SQL editor (never in this file or the repo):
--
--     select vault.create_secret('<your token>', 'github_dispatch_token');
--
-- To replace an expired token:
--     select vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), '<new token>');
--
-- Apply with:  python -m tracker scheduler     (safe to re-run)
-- Check runs:  select * from cron.job_run_details order by start_time desc limit 10;
--              select id, status_code, left(content, 200), created from net._http_response order by id desc limit 10;

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Starts one workflow on the main branch. Returns the pg_net request id (the call is async).
create or replace function public.trigger_github_workflow(workflow text)
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    tok text;
    rid bigint;
begin
    select decrypted_secret into tok from vault.decrypted_secrets where name = 'github_dispatch_token';
    if tok is null then
        raise exception 'github_dispatch_token is not in Supabase Vault yet';
    end if;
    rid := net.http_post(
        url     := 'https://api.github.com/repos/v4valyrian/roblox-tracker/actions/workflows/' || workflow || '/dispatches',
        headers := jsonb_build_object(
            'Authorization', 'Bearer ' || tok,
            'Accept', 'application/vnd.github+json',
            'X-GitHub-Api-Version', '2022-11-28',
            'User-Agent', 'roblox-tracker-scheduler',
            'Content-Type', 'application/json'),
        body    := jsonb_build_object('ref', 'main')
    );
    -- remember the trigger; the tracker fills in GitHub's answer later (tracker/scheduler_check.py)
    insert into public.dispatch_log (request_id, workflow) values (rid, workflow);
    return rid;
end
$$;

-- only the database owner may call it (never the public API key)
revoke all on function public.trigger_github_workflow(text) from public;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on function public.trigger_github_workflow(text) from %I', r);
        end if;
    end loop;
end $$;

-- the same times the workflows used to have (UTC)
select cron.schedule('tracker-hourly',    '7 * * * *',     $$select public.trigger_github_workflow('hourly.yml')$$);
select cron.schedule('tracker-enrich-6h', '37 */6 * * *',  $$select public.trigger_github_workflow('enrich-6h.yml')$$);
select cron.schedule('tracker-daily',     '23 4 * * *',    $$select public.trigger_github_workflow('daily.yml')$$);
