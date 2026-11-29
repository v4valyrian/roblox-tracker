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
-- Searches:    select keyword, status_code, requested_at from search_requests order by requested_at desc limit 20;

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

-- ---- Slow keyword search from Supabase's own address -------------------------------------------
-- Roblox limits search per internet address. GitHub's shared addresses are almost always used up,
-- Supabase's lets roughly 1 search in 3 through. So Supabase sends ONE search every 2 minutes,
-- rotating through the active keywords (never-found / longest-ago first), and the hourly run
-- reads the answers from net._http_response (kept 6 hours) via public.search_requests.
create or replace function public.search_trickle()
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    kw  text;
    rid bigint;
begin
    -- fill in the answers that came back since last time
    update public.search_requests r set status_code = h.status_code
    from net._http_response h
    where h.id = r.request_id and r.status_code is null;

    -- next keyword: stalest successful search first, then least recently tried
    select k.keyword into kw
    from public.keywords k
    left join lateral (
        select max(requested_at) filter (where status_code = 200) as last_ok,
               max(requested_at) as last_try
        from public.search_requests r where r.keyword = k.keyword
    ) s on true
    where k.active
    order by greatest(k.last_searched_at, s.last_ok) nulls first, s.last_try nulls first, k.keyword
    limit 1;
    if kw is null then
        return null;
    end if;

    rid := net.http_get(
        url     := 'https://apis.roblox.com/search-api/omni-search',
        params  := jsonb_build_object('searchQuery', kw, 'sessionId', gen_random_uuid()::text, 'pageType', 'all'),
        headers := jsonb_build_object(
            'User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
            'Accept', 'application/json'),
        timeout_milliseconds := 15000
    );
    insert into public.search_requests (request_id, keyword) values (rid, kw);
    delete from public.search_requests where requested_at < now() - interval '3 days';
    return rid;
end
$$;

revoke all on function public.search_trickle() from public;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on function public.search_trickle() from %I', r);
        end if;
    end loop;
end $$;

select cron.schedule('tracker-search-trickle', '*/2 * * * *', $$select public.search_trickle()$$);
