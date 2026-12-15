-- Roblox New Game Tracker: database schema.
-- Safe to run repeatedly (everything is IF NOT EXISTS). Apply with:  python -m tracker init-db

-- ---------------------------------------------------------------------------
-- Games we track (created within the discovery window, or added by hand)
-- ---------------------------------------------------------------------------
create table if not exists games (
    universe_id          bigint primary key,
    root_place_id        bigint,
    name                 text,
    description          text,
    creator_id           bigint,
    creator_type         text,                -- User / Group
    creator_name         text,
    creator_verified     boolean,
    group_member_count   integer,
    genre                text,                -- Roblox genre_l1 (the old `genre` field is always "All")
    genre_l2             text,
    max_players          integer,
    price                integer,             -- paid-access price, null if free
    created_at           timestamptz,
    last_updated_at      timestamptz,         -- Roblox `updated` (changes when an update ships)
    first_seen_at        timestamptz not null default now(),
    discovered_via       text,                -- chart / search / manual
    discovered_keyword   text,                -- search keyword, or chart sort id
    status               text not null default 'active'
                         check (status in ('active', 'aged_out', 'pinned', 'paused')),
    icon_url             text,
    thumbnail_url        text,                -- first thumbnail, for the dashboard
    thumbnail_ids        text,                -- comma list of thumbnail asset ids (change detection)
    enriched_6h_at       timestamptz,
    enriched_daily_at    timestamptz
);
-- columns added after the first version (safe to re-run)
alter table games add column if not exists group_checked_at timestamptz;
-- set when a dropped game comes back (rising again on Up-and-Coming); restarts its grace period
alter table games add column if not exists reactivated_at timestamptz;
-- discovered_via can now also be 'late_bloomer' (older game found on Up-and-Coming)

create index if not exists games_created_at_idx on games (created_at);
create index if not exists games_status_idx     on games (status);
create index if not exists games_creator_idx    on games (creator_id);

-- Every universe discovery has ever looked up (including old games), so we never
-- re-fetch a game we already know is too old. Also gives names for Charts watch.
create table if not exists known_universes (
    universe_id    bigint primary key,
    root_place_id  bigint,
    name           text,
    created_at     timestamptz,
    first_seen_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Time series
-- ---------------------------------------------------------------------------
create table if not exists snapshots (
    universe_id  bigint not null,
    ts           timestamptz not null,
    playing      integer,
    visits       bigint,
    favorites    bigint,
    up_votes     bigint,
    down_votes   bigint,
    primary key (universe_id, ts)
);
drop index if exists snapshots_uid_ts_desc_idx;  -- the primary key already covers (universe_id, ts)
create index if not exists snapshots_ts_idx          on snapshots (ts);

create table if not exists snapshots_daily (
    universe_id     bigint not null,
    day             date not null,           -- UTC day
    avg_playing     numeric(12,2),
    peak_playing    integer,
    visits_end      bigint,
    favorites_end   bigint,
    up_votes_end    bigint,
    down_votes_end  bigint,
    samples         integer,
    primary key (universe_id, day)
);

create table if not exists chart_positions (
    ts           timestamptz not null,
    sort_id      text not null,
    sort_name    text,
    rank         smallint not null,
    universe_id  bigint not null,
    primary key (ts, sort_id, rank)
);
-- players and votes come free with each chart entry: they power the Top & Trending page,
-- including old games we don't track
alter table chart_positions add column if not exists player_count integer;
alter table chart_positions add column if not exists up_votes bigint;
alter table chart_positions add column if not exists down_votes bigint;
create index if not exists chart_positions_ts_sort_idx on chart_positions (ts, sort_id);
create index if not exists chart_positions_uid_idx     on chart_positions (universe_id, ts);

create table if not exists search_positions (
    ts           timestamptz not null,
    keyword      text not null,
    rank         smallint not null,
    universe_id  bigint not null,
    primary key (ts, keyword, rank)
);
drop index if exists search_positions_uid_idx;  -- nothing reads search history by game or keyword
drop index if exists search_positions_kw_idx;
create index if not exists search_positions_ts_idx  on search_positions (ts);

create table if not exists game_changes (
    id           bigserial primary key,
    universe_id  bigint not null,
    ts           timestamptz not null,
    field        text not null check (field in ('updated', 'name', 'description', 'icon', 'thumbnail')),
    old_value    text,
    new_value    text
);
create index if not exists game_changes_uid_ts_idx on game_changes (universe_id, ts);

create table if not exists badge_stats (
    universe_id       bigint not null,
    badge_id          bigint not null,
    day               date not null,
    name              text,
    badge_created     timestamptz,
    awarded_count     bigint,
    past_day_awarded  bigint,
    win_rate_pct      numeric(10,4),
    primary key (universe_id, badge_id, day)
);
create index if not exists badge_stats_uid_day_idx on badge_stats (universe_id, day);

create table if not exists game_passes (
    universe_id  bigint not null,
    pass_id      bigint not null,
    day          date not null,
    name         text,
    price        integer,
    for_sale     boolean,
    primary key (universe_id, pass_id, day)
);

create table if not exists server_stats (
    universe_id      bigint not null,
    ts               timestamptz not null,
    server_count     integer,                -- page 1 only, so capped at 100
    server_count_capped boolean,             -- true when more pages existed
    avg_fill_pct     numeric(6,2),
    primary key (universe_id, ts)
);

-- ---------------------------------------------------------------------------
-- Config, alerts, health
-- ---------------------------------------------------------------------------
create table if not exists keywords (
    keyword   text primary key,
    niche     text,
    active    boolean not null default true,
    added_at  timestamptz not null default now(),
    last_searched_at timestamptz             -- search sweep rotates through stalest keywords first
);

create table if not exists alerts (
    id           bigserial primary key,
    universe_id  bigint,
    ts           timestamptz not null default now(),
    rule         text not null,
    value        text,
    seen         boolean not null default false
);
create index if not exists alerts_ts_idx on alerts (ts desc);

create table if not exists run_log (
    id           bigserial primary key,
    job          text not null,
    started_at   timestamptz not null default now(),
    finished_at  timestamptz,
    status       text,                        -- running / ok / partial / failed
    calls        integer default 0,
    errors       integer default 0,
    notes        text
);
create index if not exists run_log_started_idx on run_log (started_at desc);

-- Consecutive failed runs per undocumented endpoint (alert at 3)
create table if not exists endpoint_health (
    endpoint              text primary key,
    consecutive_failures  integer not null default 0,
    last_ok_at            timestamptz,
    last_fail_at          timestamptz,
    last_error            text
);

-- Dashboard saved filter + sort combos (used from Phase 2)
create table if not exists saved_views (
    id          bigserial primary key,
    name        text not null unique,
    filters     jsonb not null default '{}'::jsonb,
    sort        text,
    created_at  timestamptz not null default now()
);
alter table saved_views add column if not exists period text not null default '7d';
alter table saved_views add column if not exists notify boolean not null default false;

-- ---------------------------------------------------------------------------
-- Phase 2 data layer
-- ---------------------------------------------------------------------------
-- launch-speed milestones (set by track / discover; "upper" = it was already past the
-- milestone when the tracker first saw it, so the real number is at most this)
alter table games add column if not exists first_1k_at timestamptz;
alter table games add column if not exists first_1k_upper boolean;
alter table games add column if not exists first_chart_at timestamptz;
-- your own judgement of how hard a game would be to copy
alter table games add column if not exists build_effort text
    check (build_effort in ('low', 'medium', 'high'));

-- a creator's public games, for "earlier hits" (games with 1M+ visits)
create table if not exists creator_stats (
    creator_id     bigint not null,
    creator_type   text not null,              -- User / Group
    games_count    integer,
    hit_ids        bigint[] not null default '{}',   -- universe ids with 1M+ visits
    best_game_name text,
    best_game_visits bigint,
    checked_at     timestamptz,
    primary key (creator_id, creator_type)
);

-- your style tags (e.g. "Low effort", "Horror chase")
create table if not exists tags (
    tag_id      bigserial primary key,
    name        text not null unique,
    watched     boolean not null default false,
    last_alert_count integer,
    created_at  timestamptz not null default now()
);
create table if not exists game_tags (
    universe_id bigint not null,
    tag_id      bigint not null references tags (tag_id) on delete cascade,
    added_at    timestamptz not null default now(),
    primary key (universe_id, tag_id)
);

-- formats found automatically from words repeated across game names (maintain job)
create table if not exists formats (
    format_id         bigserial primary key,
    phrase            text not null unique,    -- normalized words, e.g. "ragdoll", "throw"
    label             text not null,           -- shown name, e.g. "Throw …", "… Animals"
    hidden            boolean not null default false,
    watched           boolean not null default false,
    last_alert_count  integer,
    first_detected_at timestamptz not null default now(),
    last_detected_at  timestamptz
);
create table if not exists game_formats (
    universe_id bigint not null,
    format_id   bigint not null references formats (format_id) on delete cascade,
    primary key (universe_id, format_id)
);

-- "+ Track it" from the dashboard: the next hourly run adds the game (the dashboard never calls Roblox)
create table if not exists track_requests (
    universe_id  bigint primary key,
    pin          boolean not null default false,
    requested_at timestamptz not null default now(),
    processed_at timestamptz,
    result       text
);

-- "Track a game" by Roblox link (Settings): the next hourly run turns the place id into a universe
create table if not exists track_place_requests (
    place_id     bigint primary key,
    pin          boolean not null default false,
    requested_at timestamptz not null default now(),
    processed_at timestamptz,
    result       text
);

-- saved views with "notify me of new matches": the games that matched last time
alter table saved_views add column if not exists last_match_ids bigint[];

-- notifications shown in the dashboard's bell inbox
alter table alerts add column if not exists title text;

-- icons for chart games we don't track (Top & Trending page)
alter table known_universes add column if not exists icon_url text;

-- 'removed' = Roblox took the game down (content restricted / title unavailable)
alter table games drop constraint if exists games_status_check;
alter table games add constraint games_status_check
    check (status in ('active', 'aged_out', 'pinned', 'paused', 'removed'));
alter table games add column if not exists removed_at timestamptz;

-- every scheduler trigger and GitHub's answer (Supabase only keeps answers for 6 hours)
create table if not exists dispatch_log (
    request_id    bigint primary key,
    workflow      text not null,
    requested_at  timestamptz not null default now(),
    status_code   integer,
    content       text,
    checked_at    timestamptz,
    outcome       text            -- ran / rejected / missed / unknown
);

-- slow keyword search sent by Supabase itself (db/scheduler.sql, search_trickle): one search every
-- 2 minutes from Supabase's address, because GitHub's shared addresses are almost always blocked.
-- The hourly run reads the answers (tracker/jobs/discover.py) and fills processed_at.
create table if not exists search_requests (
    request_id    bigint primary key,
    keyword       text not null,
    requested_at  timestamptz not null default now(),
    status_code   integer,
    processed_at  timestamptz
);
create index if not exists search_requests_open_idx on search_requests (requested_at) where processed_at is null;

-- Categories page: the genre of every game seen on a chart (old games too)
alter table known_universes add column if not exists genre text;
alter table known_universes add column if not exists genre_l2 text;
update known_universes k set genre = g.genre, genre_l2 = g.genre_l2
  from games g where g.universe_id = k.universe_id and k.genre is null and g.genre is not null;

-- one row per chart game per day (kept 90 days): what each game did on Roblox's charts that day.
-- Built hourly from chart_positions (whose untracked rows are only kept 8 days).
create table if not exists chart_daily (
    universe_id  bigint not null,
    day          date not null,                -- UTC day
    avg_ccu      integer,                      -- average CCU over that day's chart pulls
    peak_ccu     integer,
    best_rank    smallint,
    best_sort    text,                         -- the chart where it ranked best
    sorts        text[],                       -- every chart it was on that day
    up_votes     bigint,
    down_votes   bigint,
    samples      smallint,                     -- chart pulls that day (hourly = up to 24)
    primary key (universe_id, day)
);
create index if not exists chart_daily_day_idx on chart_daily (day);

-- backfill milestones from history we already have (no-ops once filled)
update games g
   set first_1k_at = x.ts,
       first_1k_upper = not exists (select 1 from snapshots s2 where s2.universe_id = g.universe_id
                                    and s2.ts < x.ts and s2.playing < 1000)
  from (select universe_id, min(ts) as ts from snapshots where playing >= 1000 group by 1) x
 where x.universe_id = g.universe_id and g.first_1k_at is null;
update games g
   set first_chart_at = x.ts
  from (select universe_id, min(ts) as ts from chart_positions group by 1) x
 where x.universe_id = g.universe_id and g.first_chart_at is null;

-- ---------------------------------------------------------------------------
-- Built-in genre sweep (covers all of Roblox). Add more from the dashboard later.
-- ---------------------------------------------------------------------------
insert into keywords (keyword, niche) values
    ('obby', 'obby'), ('tycoon', 'tycoon'), ('simulator', 'simulator'), ('horror', 'horror'),
    ('roleplay', 'roleplay'), ('survival', 'survival'), ('fighting', 'fighting'), ('shooter', 'shooter'),
    ('racing', 'racing'), ('tower defense', 'tower defense'), ('anime', 'anime'), ('escape', 'escape'),
    ('puzzle', 'puzzle'), ('story', 'story'), ('sandbox', 'sandbox'), ('adventure', 'adventure'),
    ('party', 'party'), ('sports', 'sports'), ('pets', 'pets'), ('farming', 'farming'),
    ('building', 'building'), ('hangout', 'hangout'), ('parkour', 'parkour'), ('rng', 'rng'),
    ('idle', 'idle')
on conflict (keyword) do nothing;

-- ---------------------------------------------------------------------------
-- Supabase safety: tables in `public` are exposed through Supabase's REST API.
-- Turn on row level security with no policies, so the anon/public key can read
-- nothing until the Phase 2 dashboard adds explicit read-only policies.
-- The collector connects as the database owner and is not affected.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
    foreach t in array array['games','known_universes','snapshots','snapshots_daily','chart_positions',
                             'search_positions','game_changes','badge_stats','game_passes','server_stats',
                             'keywords','alerts','run_log','endpoint_health','saved_views',
                             'creator_stats','tags','game_tags','formats','game_formats','track_requests',
                             'track_place_requests','chart_daily','dispatch_log','search_requests']
    loop
        execute format('alter table %I enable row level security', t);
    end loop;
end $$;
