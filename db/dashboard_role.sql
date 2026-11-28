-- The dashboard's own database login: `dashboard_app`.
-- It can read the tracker's data and change only your own things (tags, build effort, pins,
-- saved views, watches, track requests, search terms, notifications read/unread).
-- It cannot delete collected data, and the public/anon key stays blocked by row level security.
--
-- Apply with:  python -m tracker dashboard-role     (safe to re-run)
-- Then set its password yourself in Supabase's SQL editor (never in this file or the repo):
--     alter role dashboard_app with login password 'choose-a-long-password';
-- The dashboard's DATABASE_URL then uses the Session pooler string with user
-- `dashboard_app.<project-ref>` instead of `postgres.<project-ref>`.

do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'dashboard_app') then
        create role dashboard_app nologin;   -- becomes able to log in once you set its password
    end if;
end $$;

grant usage on schema public to dashboard_app;

-- read
grant select on games, known_universes, snapshots, snapshots_daily, chart_positions, game_changes,
                badge_stats, game_passes, tags, game_tags, formats, game_formats, saved_views, alerts,
                keywords, run_log, endpoint_health, track_requests, track_place_requests, creator_stats,
                chart_daily
   to dashboard_app;
grant select on v_game_metrics, v_formats, v_chart_now to dashboard_app;

-- write: only your own judgement and requests
grant update (build_effort, status) on games to dashboard_app;
grant update (seen) on alerts to dashboard_app;
grant update (hidden, watched) on formats to dashboard_app;
grant insert, update, delete on tags, game_tags, saved_views to dashboard_app;
grant insert, update on track_requests, track_place_requests, keywords to dashboard_app;
grant usage on sequence tags_tag_id_seq, saved_views_id_seq to dashboard_app;

-- row level security: policies that apply to this login only (anon/authenticated stay blocked)
do $$
declare t text;
begin
    foreach t in array array['games','known_universes','snapshots','snapshots_daily','chart_positions',
                             'game_changes','badge_stats','game_passes','tags','game_tags','formats',
                             'game_formats','saved_views','alerts','keywords','run_log','endpoint_health',
                             'track_requests','track_place_requests','creator_stats','chart_daily']
    loop
        execute format('drop policy if exists dashboard_read on %I', t);
        execute format('create policy dashboard_read on %I for select to dashboard_app using (true)', t);
    end loop;
    foreach t in array array['games','alerts','formats','tags','game_tags','saved_views','track_requests',
                             'track_place_requests','keywords']
    loop
        execute format('drop policy if exists dashboard_update on %I', t);
        execute format('create policy dashboard_update on %I for update to dashboard_app using (true) with check (true)', t);
    end loop;
    foreach t in array array['tags','game_tags','saved_views','track_requests','track_place_requests','keywords']
    loop
        execute format('drop policy if exists dashboard_insert on %I', t);
        execute format('create policy dashboard_insert on %I for insert to dashboard_app with check (true)', t);
    end loop;
    foreach t in array array['tags','game_tags','saved_views']
    loop
        execute format('drop policy if exists dashboard_delete on %I', t);
        execute format('create policy dashboard_delete on %I for delete to dashboard_app using (true)', t);
    end loop;
end $$;
