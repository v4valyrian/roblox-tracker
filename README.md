# Roblox New Game Tracker

Finds Roblox games created in the last 30 days, snapshots their public stats every hour, and
computes growth, quality and retention metrics from that history. See
`Roblox New Game Tracker Build Spec.md` for the full design.

**Status: Phase 1 (collector + database).** The dashboard is Phase 2.

## What runs when

**Supabase is the clock.** GitHub's own `schedule:` trigger skipped every slot on this repo, so a
Supabase `pg_cron` job calls GitHub's API to start each workflow on time (`db/scheduler.sql`,
installed with `python -m tracker scheduler`). It uses a fine-grained GitHub token (Actions: read
and write on this repo only) stored in Supabase Vault as `github_dispatch_token`. **The token
expires**: when it does, runs stop. Replace it with the one-liner at the top of `db/scheduler.sql`.
The times below are the cron times (UTC).

| Workflow | Schedule (UTC) | Command | Does |
| --- | --- | --- | --- |
| `hourly.yml` | every hour at :07 | `python -m tracker hourly` | track (stats + votes for all games) → discover (charts + search sweep) → track_new (first snapshot of games just found) → refresh `v_game_metrics` |
| `enrich-6h.yml` | every 6 h at :37 | `python -m tracker enrich-6h` | servers (page 1), icons, thumbnails |
| `daily.yml` | 04:23 | `python -m tracker daily` | badges (60/min), game passes, studio track records, weekly re-check of dropped games, then maintenance (rollups, aging, size check) |
| *(Supabase only)* | every 2 min | `public.search_trickle()` | one keyword search from Supabase's own address; the next hourly run reads the answers |
| `setup-db.yml` | manual | `python -m tracker init-db` | create/upgrade tables and the metrics view |

## Setup (one time)

### 1. Supabase
1. Create a project at supabase.com (free plan). Save the database password.
2. Click **Connect** → copy the **Session pooler** connection string (port 5432).
   Use the pooler, not "Direct connection": GitHub's runners only have IPv4 and Supabase's
   direct connection is IPv6 only on the free plan.
3. Put it in a `.env` file in this folder (copy `.env.example`), replacing `[YOUR-PASSWORD]`.

### 2. Create the tables and test locally
```powershell
.\.venv\Scripts\python -m tracker init-db
.\.venv\Scripts\python -m tracker hourly
.\.venv\Scripts\python -m tracker status
```
(First time on a new machine: `python -m venv .venv` then `.\.venv\Scripts\pip install -r requirements.txt`.)

### 3. GitHub
1. Create a **private** repository and push this folder to it (the `.env` file is git-ignored).
2. Repo **Settings → Secrets and variables → Actions → New repository secret**:
   - `DATABASE_URL`: the Session pooler string
   - `ALERT_WEBHOOK_URL`: optional, a Discord webhook or Telegram sendMessage URL
3. Optional repository **variables** (same page, Variables tab): `MAX_GAME_AGE_DAYS`,
   `TRACK_MAX_AGE_DAYS`, `MIN_PLAYERS_DAY7`, `SEARCH_ROTATION_RUNS`, `DB_SIZE_ALERT_MB`.
4. **Actions** tab → enable workflows → run **setup database** once, then **hourly** once by hand to check it.

## Is it working?

- **GitHub → Actions:** each run gets a ✅ or ❌. An hourly run only goes red if `track` itself
  failed, which means that hour's snapshots are missing. Open a run and look at its **Summary** for a
  table of every job (ok / partial / failed, calls, errors) and its notes, such as new games found.
- **⚠️ partial** means some calls failed but the run carried on. On GitHub that's usually
  search: Roblox often rate-limits search on GitHub's shared IPs. When that happens, search gives up
  after a few seconds, charts and tracking still run, and the skipped keywords are tried first next hour.
  Because of that, Supabase also sends one search every 2 minutes from its own address
  (`search_trickle` in `db/scheduler.sql`, ≈1 in 3 gets through), and the hourly run reads those
  answers. Check them with `select keyword, status_code, requested_at from search_requests order by requested_at desc limit 20;`
- **Alerts:** if charts, search or game passes fail 3 runs in a row, or the database nears
  400 MB, a row goes into the `alerts` table (and to Discord/Telegram if `ALERT_WEBHOOK_URL` is set).
- **From your PC:** `.\.venv\Scripts\python -m tracker status`.

## Handy commands
```powershell
.\.venv\Scripts\python -m tracker status                                         # health, counts, size
.\.venv\Scripts\python -m tracker add-game https://www.roblox.com/games/123/Name  # track a game by URL
.\.venv\Scripts\python -m tracker add-game 123456 --pin                          # keep tracked past 60 days
```

Look at the data in Supabase → SQL editor, for example:
```sql
select name, days_since_launch, players_now, growth_24h_pct, growth_7d_pct, visits_per_day,
       like_ratio_pct, favorites_per_1k_visits, est_session_min, best_chart_rank_now
from v_game_metrics
where days_since_launch < 30
order by players_now desc nulls last
limit 50;
```

## Layout
```
tracker/
  http.py           Roblox HTTP client: 429/backoff, per-endpoint throttle, call/error counts
  roblox/api.py     documented endpoints (games, votes, badges, servers, thumbnails, groups, places)
  roblox/explore.py Charts (undocumented, isolated parser)
  roblox/search.py  keyword search (undocumented, isolated parser)
  roblox/gamepasses.py game passes (undocumented, isolated parser)
  jobs/             discover, track, enrich_6h, enrich_daily, maintain
  runlog.py         run_log rows + endpoint failure alerts (3 failed runs in a row)
  alerts.py         alerts table + optional webhook
db/schema.sql       tables, indexes, built-in keywords, row level security
db/views.sql        v_game_metrics (materialized, refreshed hourly)
```

## Which games are tracked

- **New games:** discovery adds any game *created* in the last 60 days (`MAX_GAME_AGE_DAYS`).
  Roblox has no public release date, only `created` (when the game was made in Studio).
  A game can sit private for a while before release, so "days old" can overstate how new it is.
- **Late bloomers:** any game on **Up-and-Coming** is added whatever its age (marked
  `discovered_via = late_bloomer`). This also catches games created long ago but released recently.
- **Keep or drop:** past 60 days old (`TRACK_MAX_AGE_DAYS`), a game is kept only while it's still
  rising: 7-day growth of at least +20% (`KEEP_GROWTH_PCT`), or on Up-and-Coming, Top Trending or a
  "Trending in …" chart in the last 24h. Otherwise it's dropped (`aged_out`): no more tracking,
  history kept, hidden from the dashboard. A dropped game comes back (and shows in the inbox as a
  late bloomer) when it reappears on Up-and-Coming, Top Trending or a "Trending in …" chart (checked
  hourly), or when the **weekly re-check** (`recheck`, run by the daily workflow every
  `RECHECK_EVERY_DAYS` = 7) finds its players now at least +50% above its last tracked week's
  average and at least 50 (`COMEBACK_GROWTH_PCT`, `COMEBACK_MIN_PLAYERS`). One call covers 50 games.
  Newly added or returning games get 14 days' grace (`NEW_GAME_GRACE_DAYS`). Pinned games are never dropped.
- **Every chart game** (old giants included) gets its rank, CCU and likes stored each hour from the
  chart data itself, at no extra cost. That's for the Top & Trending page. Rows for games we
  don't track are pruned after 8 days.
- **Taken-down games** leave the dashboard, and are checked every 6 hours (`restored`): one that Roblox
  puts back up is tracked again and shows in the inbox as "Back online".

## Dashboard (`dashboard/`, Next.js on Vercel)

Pages: Rising now, Top & Trending, Trends, game page, Launch benchmarks, Settings. It reads Supabase
**server-side** with its own limited login `dashboard_app` (`db/dashboard_role.sql`): it reads
everything and can only change your tags, build effort, pins, saved views, watches, track
requests, search terms and notification read state. It never calls Roblox.

- Local: `npm --prefix dashboard install`, then `npm --prefix dashboard run dev`. It reads
  `DATABASE_URL` from the root `.env`, and opens without a password when `DASHBOARD_PASSWORD` isn't set.
- Vercel: Root Directory `dashboard`, env vars `DATABASE_URL` (Session pooler string with user
  `dashboard_app.<project-ref>`) and `DASHBOARD_PASSWORD`. Region `lhr1` (next to Supabase, see `vercel.json`).

## Data for the dashboard (Phase 2)

| View | One row per | Used by |
|---|---|---|
| `v_game_metrics` (materialized) | tracked game | Rising now, game page: CCU, growth (24h / 7d / 15d / 30d / since first seen), momentum, from peak, traffic, likes, favs/1k, session, days to 1k and to first chart (with "upper bound" flags), charts, Top Earning, studio hits, passes, tags, formats |
| `v_formats` | format or tag | Trends: games, launches per week, wave stage, CCU, average growth / from peak / likes / favs, top 3 games |
| `v_chart_now` | game on a Roblox chart (old games too) | Top & Trending: rank, CCU, likes, rank 24h / 7d ago and at first data, tracked or not, icon |

- **Formats** (`tracker/formats.py`, hourly): words or two-word phrases shared by 3+ tracked games'
  names (`MIN_FORMAT_GAMES`). Set `formats.hidden = true` to hide noise like "World".
- **Your tags and build effort**: the `tags` / `game_tags` tables and `games.build_effort`.
- **"+ Track it"**: the dashboard inserts into `track_requests`, and the next hourly run adds the game.
- **Studio track record**: `creator_stats`, a creator's public games, re-checked weekly. An
  "earlier hit" is another game with 1M+ visits.
- **Notifications** (bell inbox): the `alerts` table. Kinds: late bloomers, the daily new-games
  count, new games in a watched format or tag, and tracker problems.
- Server stats are no longer collected (rate-limited and not useful for spotting trends).

## Notes and differences from the spec

Endpoint shapes were checked live on 2026-11-26:

- **Charts:** `get-sorts` returns the games inline (≈5 pages via `sortsPageToken`, ≈26 sorts,
  up to 100 games each), so `get-sort-content` isn't called.
- **Search:** returns 40 games per page; top 50 takes 2 calls (`pageToken`). Supabase's slow search
  reads page 1 only (40 games).
- **Genre:** Roblox's `genre` field is always `"All"` now; `genre_l1`/`genre_l2` are stored instead.
- **Search rotation:** each hourly run searches 1/6 of the keywords (stalest first), so every
  keyword runs every 6 hours (matching "search rank every 6 hours"). This keeps the hourly
  GitHub job short. Charts still run every hour. Set `SEARCH_ROTATION_RUNS=1` on the VPS.
- **`known_universes`** caches every game ID discovery has looked up (old ones too), so a
  game that is too old is never fetched again. It also gives names for the Charts page.
- **Description changes** are detected hourly in `track` (the data comes with the hourly call
  at no extra cost) instead of in `enrich_6h`. Static info is also refreshed hourly for the same reason.
- **Chart/search positions** are kept for every game on the chart, but rows for games we
  don't track are pruned after 8 days to save space. Tracked games then keep one chart row per
  chart per day (the best rank). Search positions aren't shown anywhere, so they're only kept 3 days
  (`SEARCH_POSITIONS_DAYS`). Badges and passes are kept daily for 14 days (`DAILY_STATS_DAYS`), then weekly.
- **Supabase safety:** row level security is on for every table with no policies, so the
  public/anon key can read nothing. The collector connects as the owner. Phase 2 adds read-only
  policies for the dashboard.
- **Status `paused`** is used by the space saver (off by default, `MIN_PLAYERS_DAY7=0`).

### Real rate limits (measured 2026-11-26, unauthenticated, per IP)
Roblox's `x-ratelimit-*` headers say 300/min, but the real limits are much lower:

| Endpoint | Real limit | Client setting (`tracker/http.py`) |
| --- | --- | --- |
| `games/v1/games` | ~20 requests/min, any batch size | 16/min, always 50 IDs per call |
| `games/v1/games/votes` | 30+/min fine | 30/min |
| `games/v1/games/{place}/servers` | **~6/min** | 5/min, and only the 15 busiest games per 6-hour run (`SERVERS_MAX_PER_RUN`; games with 0 players get a 0 row without a call) |
| game passes | 40 at 3/s fine | 90/min |
| badges | ~100/min (Oct 2026 change) | 60/min |
| `groups/v1/groups/{id}` | **7/min** (measured 2026-12-15) | 7 groups per hourly run (`GROUPS_MAX_PER_RUN`), never-checked first, then stalest |

After a 429, Roblox blocks the endpoint for about 60 s and sends no `retry-after` header. So
the client pauses that endpoint for 5, 10, 20, then 40 s, instead of the spec's 1/2/4 s
(those retries would all land inside the block). Other errors use 1, 2, 4, 8 s.

### GitHub Actions minutes (private repo)
GitHub rounds every job up to the whole minute. Rough monthly use:
- hourly: about 1 to 2 min × 720 runs
- 6-hourly: about 2 to 5 min × 120 runs
- daily: about 1 s per tracked game for badges (the 60/min throttle), so 500 games ≈ 9 min × 30 runs

That fits the free allowance at a few hundred tracked games. As the game count grows, the daily
badge pass is the first thing to outgrow it. Check **Settings → Billing → Actions usage** after
the first week. If it gets tight, move to the VPS (Phase 4) earlier.
