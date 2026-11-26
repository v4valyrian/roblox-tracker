# Roblox New Game Tracker: Build Spec

Nov 26, 2026 · @Aiman

## Overview

Build a private tool that finds Roblox games created in the last 30 days, tracks them every hour, and ranks them by how fast they are growing. It runs free at first (GitHub Actions + Supabase), then moves to a $5 to $10/month server with the same code.

**What it does**

1. **Discovers** new games from Roblox's Charts and from a broad sweep of genre searches covering all of Roblox.
2. **Tracks** each game's public stats on a schedule and stores every snapshot, building a history Roblox does not keep.
3. **Calculates** growth, quality and retention metrics from that history.
4. **Shows** a dashboard where every metric can be filtered and sorted, so you decide what counts as rising.

**How to use this spec with Claude Code**

- Hand Claude Code this whole document and ask it to build Phase 1 first (see Build phases).
- Tell it to stop after each phase so you can test before moving on.
- Everything marked **Verify at build time** is an undocumented Roblox endpoint: Claude Code should call it once, inspect the real response, and adapt the parser before writing the collector.
- No setup decisions are needed to start: the tool tracks every new game it finds, with no niche list and no thresholds.

## Architecture and stack

&#91;embedded content: system architecture · 5 parts\]

The collector calls Roblox, writes snapshots to Postgres, and fires alerts; the dashboard only reads the database. Stack: Python 3.12 (`httpx`, `psycopg`) for jobs, Postgres for storage, Next.js for the dashboard. In the free phase the jobs run on GitHub Actions and the database is Supabase; in the paid phase everything moves to one small VPS with no code changes, only new environment variables.

## Data sources

All data comes from Roblox's public web endpoints, no login needed. Roblox keeps no history, so every value is a snapshot we store ourselves.

| Purpose | Endpoint | Key fields | Batching and limits | Status |
| --- | --- | --- | --- | --- |
| Core game stats | `GET https://games.roblox.com/v1/games?universeIds=1,2,3` | `id`, `rootPlaceId`, `name`, `description`, `creator{id,name,type,hasVerifiedBadge}`, `playing`, `visits`, `favoritedCount`, `maxPlayers`, `created`, `updated`, `genre`, `price` | Max **50** IDs per call (docs say 100, real limit is 50) | Documented |
| Likes and dislikes | `GET https://games.roblox.com/v1/games/votes?universeIds=...` | `upVotes`, `downVotes` | Max 50 IDs per call | Documented |
| Charts (discovery) | `GET https://apis.roblox.com/explore-api/v1/get-sorts?sessionId={uuid}&device=computer&country=all` then `GET .../explore-api/v1/get-sort-content?sessionId={uuid}&sortId={sortId}` | Sort names, games in order (universe IDs) | `sessionId` = any random UUID | **Verify at build time** (undocumented) |
| Keyword search (discovery) | `GET https://apis.roblox.com/search-api/omni-search?searchQuery={keyword}&sessionId={uuid}` | Games matching the keyword, in rank order | Page through results with the returned page token | **Verify at build time** (undocumented) |
| Badge stats | `GET https://badges.roblox.com/v1/universes/{universeId}/badges?limit=100&sortOrder=Asc` | Per badge: `id`, `name`, `created`, `statistics.awardedCount`, `statistics.pastDayAwardedCount`, `statistics.winRatePercentage` | One call per game; Roblox cut unauthenticated badge limits to about **100/min per IP** in Oct 2026, so throttle to 60/min | Documented |
| Game passes | `GET https://apis.roblox.com/game-passes/v1/universes/{universeId}/game-passes?passView=Full&pageSize=100` | Pass `id`, `name`, `price`, `isForSale` | One call per game | **Verify at build time** |
| Servers | `GET https://games.roblox.com/v1/games/{rootPlaceId}/servers/Public?limit=100` | Per server: `playing`, `maxPlayers` | Uses the **place** ID, not universe ID; only page 1 needed | Documented |
| Icons and thumbnails | `GET https://thumbnails.roblox.com/v1/games/icons?universeIds=...&size=150x150&format=Png` and `GET https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=...` | `imageUrl` per game | Batch; icons about 130/min | Documented |
| Studio group size | `GET https://groups.roblox.com/v1/groups/{groupId}` | `memberCount` | Only when creator type is Group | Documented |
| Place to universe lookup | `GET https://apis.roblox.com/universes/v1/places/{placeId}/universe` | `universeId` | For games added by URL | Documented |

**Rules for every request**

- Handle HTTP 429: read the `retry-after` header, else back off exponentially (1s, 2s, 4s, max 5 tries).
- Send a normal `User-Agent` and keep total traffic low: at 3,000 games, the hourly core pass is about 60 batched calls for stats + 60 for votes.
- Log every failed call with endpoint, status and time, so a broken undocumented endpoint shows up fast.
- Sources: [Roblox Games API](https://create.roblox.com/docs/cloud/reference/domains/games), [Badges API](https://create.roblox.com/docs/cloud/reference/domains/badges), [rate limits](https://create.roblox.com/docs/cloud/reference/rate-limits), [explore and search endpoints (DevForum)](https://devforum.roblox.com/t/robloxs-games-api/3483783), [50-ID limit (DevForum)](https://devforum.roblox.com/t/game-api-maximum-universe-id-is-wrong/3098378), [Oct 2026 rate limit change](https://devforum.roblox.com/t/api-update-api-rate-limit-tuning/4906160/1).

## Metrics

Collect every raw metric from day one, because missed history can't be recovered. The dashboard shows the 10 core metrics in Phase 2 and the rest in Phase 3.

### Raw metrics (stored every snapshot)

| Metric | Source field | How often |
| --- | --- | --- |
| Players now | `playing` | Every run (hourly, later every 15 to 30 min) |
| Total visits | `visits` | Every run |
| Favorites | `favoritedCount` | Every run |
| Likes, dislikes | `upVotes`, `downVotes` | Every run |
| Chart position | rank in each sort | Every run |
| Search rank per keyword | rank in search results | Every 6 hours |
| Last updated date | `updated` | Every run (change = an update shipped) |
| Name, description, icon, thumbnails | `name`, `description`, image URLs | Every 6 hours (store only when changed) |
| Badge stats | `awardedCount`, `pastDayAwardedCount`, `winRatePercentage` per badge | Once a day |
| Game passes | count, prices | Once a day |
| Servers | server count, players per server | Every 6 hours |
| Studio group size | `memberCount` | Once a day |
| Static info | `created`, `genre`, `maxPlayers`, creator, verified badge | On discovery, refreshed daily |

### Calculated metrics

`Δ` means the change between two snapshots. Windows use the snapshot closest to the target time.

| Group | Metric | Formula | Why it matters |
| --- | --- | --- | --- |
| Growth | Player growth 24h % | (avg players last 3h ÷ avg players same 3h yesterday) − 1 | Daily momentum, smoothed against hourly noise |
| Growth | Player growth 7d % | (avg players last 24h ÷ avg players 24h a week ago) − 1 | Main "gaining traction" signal |
| Growth | Visits per day | Δ visits over the last 24h | Raw traffic |
| Growth | Visit acceleration | visits/day today ÷ average visits/day over prior 3 days | Speeding up or slowing down |
| Growth | Peak vs average | max players 24h ÷ avg players 24h | Near 1 = steady; above 3 = spiky (likely ads or a one-off) |
| Growth | Days since launch | now − `created` | Filter for new games |
| Growth | Days to 100 / 1,000 players | first snapshot where players ≥ threshold − `created` | Launch speed, comparable across games |
| Quality | Like ratio | upVotes ÷ (upVotes + downVotes) | Player sentiment |
| Quality | Favorites per 1,000 visits | favorites ÷ visits × 1,000 | How much players love it |
| Quality | Daily favorite rate | Δ favorites 24h ÷ Δ visits 24h × 1,000 | Whether quality holds as it grows |
| Retention | Est. session length (min) | (avg players 24h × 1,440) ÷ visits per day | Sticky games keep players longer |
| Retention | New players per day | `pastDayAwardedCount` of the welcome badge (the badge with the highest `awardedCount`) | Closest public proxy for new users |
| Retention | Badge funnel % | each badge's `awardedCount` ÷ welcome badge `awardedCount` | How far players progress |
| Updates | Update frequency | count of `updated` changes in the last 30 days | How active the dev is |
| Updates | Post-update lift % | (avg players 48h after update ÷ avg players 48h before) − 1 | Which updates move players |
| Updates | Creative change lift % | same formula, around a name, icon or thumbnail change | Free A/B test data from other devs |
| Monetization | Pass count, min/median/max price | from game passes | How it monetizes (revenue is not public) |
| Discovery | Chart entries and best rank | from chart snapshots | Whether the algorithm is pushing it |
| Market | New games per keyword per week | count of discovered games by keyword and created week | How crowded a niche is getting |
| Market | Players per genre/keyword | sum of players across tracked games | Rising or dying niches |
| Studio | Track record | count of the creator's other games ever above 1,000 players | Experienced studios launch faster |

### Core 10 for the first dashboard

Players now, growth 24h and 7d, visits per day, days since launch, like ratio, favorites per 1,000 visits, est. session length, chart positions, last update + post-update lift, new players per day.

Session length assumes each visit is one session and counts repeat visits; read it as a relative score between games, not exact minutes.

## Database schema

Postgres (Supabase in the free phase, same schema on the VPS later). Hourly snapshots for 3,000 games come to about 10 MB/day, so 500 MB lasts roughly 6 weeks.

| Table | One row per | Columns | Notes |
| --- | --- | --- | --- |
| `games` | game (universe) | `universe_id` PK, `root_place_id`, `name`, `creator_id`, `creator_type`, `creator_name`, `creator_verified`, `group_member_count`, `genre`, `max_players`, `created_at`, `last_updated_at`, `first_seen_at`, `discovered_via` (chart / search / manual), `discovered_keyword`, `status` (active / aged\_out / pinned) | Static info, refreshed daily |
| `snapshots` | game per run | `universe_id`, `ts`, `playing`, `visits`, `favorites`, `up_votes`, `down_votes` | Biggest table. PK (`universe_id`, `ts`) |
| `snapshots_daily` | game per day | `universe_id`, `day`, `avg_playing`, `peak_playing`, `visits_end`, `favorites_end`, `up_votes_end`, `down_votes_end` | Rollup kept forever |
| `chart_positions` | game per sort per run | `ts`, `sort_id`, `sort_name`, `rank`, `universe_id` | Only top 100 per sort |
| `search_positions` | game per keyword per run | `ts`, `keyword`, `rank`, `universe_id` | Top 50 per keyword |
| `game_changes` | detected change | `universe_id`, `ts`, `field` (updated / name / description / icon / thumbnail), `old_value`, `new_value` | Feeds update and creative lift metrics |
| `badge_stats` | badge per day | `universe_id`, `badge_id`, `day`, `name`, `awarded_count`, `past_day_awarded`, `win_rate_pct` | Daily |
| `game_passes` | pass per day | `universe_id`, `pass_id`, `day`, `name`, `price`, `for_sale` | Daily; store only on change if space gets tight |
| `server_stats` | game per run | `universe_id`, `ts`, `server_count`, `avg_fill_pct` | Every 6 hours |
| `keywords` | keyword | `keyword` PK, `niche`, `active` | Built-in genre search terms; add more anytime from the dashboard |
| `alerts` | fired alert | `universe_id`, `ts`, `rule`, `value`, `seen` | Dashboard inbox |
| `run_log` | job run | `job`, `started_at`, `finished_at`, `calls`, `errors`, `notes` | Health and debugging |

**Indexes:** `snapshots (universe_id, ts DESC)`, `snapshots (ts)`, `chart_positions (ts, sort_id)`, `games (created_at)`, `games (status)`.

**Retention rules (nightly job)**

1. Roll up `snapshots` older than 14 days into `snapshots_daily`, then delete those raw rows.
2. A game older than 60 days becomes `aged_out` and stops being tracked, unless `pinned`. Its daily history stays.
3. Space saver (OFF for the first 30 days: MIN\_PLAYERS\_DAY7=0, every game is tracked hourly; revisit after 30 days of data): when turned on, a game that never passed 20 players by day 7 stops being tracked hourly. Its history stays, and it comes back if it shows up on a Chart.
4. Store a `game_changes` row only when a value actually changes.

**Metrics as SQL views:** build the calculated metrics as views (or a materialized view refreshed hourly) named `v_game_metrics`, one row per active game, so the dashboard reads one place.

## Collector jobs

Five jobs, written in Python as one package with a separate entry point per job. On GitHub Actions each job is a scheduled workflow; on the VPS the same commands run from cron.

| Job | Free phase schedule | VPS schedule | What it does |
| --- | --- | --- | --- |
| `discover` | Every hour (runs before `track`) | Every 30 min | Pull every Chart sort; run each term in the built-in genre list through search (top 50). For each universe ID not yet in `games`, fetch core stats; add it if `created` is within 30 days. Save chart and search positions. |
| `track` | Every hour | Every 15 to 30 min | For all `active` and `pinned` games: core stats + votes in batches of 50, write `snapshots`. Compare `updated`, `name` to the last values and write `game_changes`. Check alert rules. |
| `enrich_6h` | Every 6 hours | Every 6 hours | Servers (page 1), icon and thumbnail URLs, description. Write changes only. |
| `enrich_daily` | Once a day | Once a day | Badges (throttled to 60/min), game passes, group member count, static info refresh. |
| `maintain` | Once a day | Once a day | Rollups, aging out, refresh `v_game_metrics`, database size check, prune `run_log` to 30 days. |

**Combine to save free minutes:** in the free phase, run `discover` + `track` as one workflow so it uses one runner per hour (about 720 runs a month).

**Discovery is open, not niche-based**

The built-in genre list covers all of Roblox, so no niche is left out: obby, tycoon, simulator, horror, roleplay, survival, fighting, shooter, racing, tower defense, anime, escape, puzzle, story, sandbox, adventure, party, sports, pets, farming, building, hangout, parkour, RNG, idle. It lives in the `keywords` table, so terms can be added later from the dashboard.

**No thresholds: you filter and sort instead**

- The tool flags nothing as "rising" on its own. Every game it finds is tracked, and the dashboard filters and sorts on any metric.
- The one built-in alert is the database size warning at 400 MB (free phase), so you know when to move to the VPS.
- Optional later: a saved dashboard view can send a Discord or Telegram message when a new game starts matching it.

When turned on, alert messages go to the `alerts` table and to a webhook URL set in an environment variable.

**Reliability**

- Each job writes a `run_log` row with calls made and errors.
- If an undocumented endpoint fails 3 runs in a row, raise an alert instead of silently collecting nothing.
- Never let one game's error stop the batch; skip and log it.

## Dashboard

A small web app reading `v_game_metrics` and the snapshot tables. Suggested: Next.js on Vercel's free tier with a read-only Supabase key, protected by a password so it stays private. On the VPS it can run on the same server.

**Pages**

1. **Rising now (home).** Table of games under 30 days old, sorted by 7-day growth by default. Columns: icon, name, days since launch, players now, growth 24h, growth 7d, visits/day, like ratio, favorites per 1,000 visits, est. session length, best chart rank, last update. Every column sorts. Filters: a min/max range on any metric (players, growth 24h and 7d, visits/day, like ratio, favorites per 1,000 visits, session length, days since launch, new players per day, and the rest), plus genre, search term and chart presence. Click a row to open the game page.
2. **Game page.** Header with icon, links to the Roblox page, creator and group size. Charts: players over time (with update and name/icon change markers on the line), visits per day, favorites per 1,000 visits over time, chart rank over time. Panels: badge funnel, game passes and prices, server count and fill, change history. A **Pin** button keeps it tracked past 60 days.
3. **Charts watch.** Today's games on each Roblox sort, with new entries highlighted and rank change vs. yesterday.
4. **Niches.** One row per keyword: new games this week vs. last week, total players across tracked games, top 3 rising games. Shows which niches are heating up or getting crowded.
5. **Launch benchmarks.** For games that reached 1,000 players: median days to 100 and to 1,000, median like ratio and session length. Use it as the target for your own launch.
6. **Alerts and settings.** Saved views, search term editor, optional alerts, database size and last run status.

**Design notes**

- Saved views: save any filter + sort combo (for example "under 14 days, sorted by 7-day growth") in a saved\_views table (name, filters as JSON, sort) and open it in one click.
- Show growth as % with a colored arrow, and grey out games with fewer than 24 hours of data (growth is unreliable).
- Mobile friendly, since you will check it on your phone.

## Build phases

&#91;embedded content: build roadmap · 4 phases, 3 gates\]

Start Phase 1 right away, since history only builds from the day collection starts; the dashboard can come a few days later. Phase 3 can wait until you have a couple of weeks of data, and Phase 4 is triggered by database size, not by a date.

## Setup, config and open decisions

**Accounts you create (free)**

- [ ] GitHub account + a **private** repository for the code
- [ ] Supabase account + one project (copy the database URL and service key)
- [ ] Vercel account for the dashboard (optional until Phase 2)
- [ ] Discord webhook or Telegram bot for alerts (optional)

**Environment variables** (GitHub Actions secrets, later a `.env` on the VPS)

| Name | Value |
| --- | --- |
| `DATABASE_URL` | Supabase Postgres connection string |
| `SUPABASE_ANON_KEY` | Read-only key for the dashboard |
| `DASHBOARD_PASSWORD` | Password to open the dashboard |
| `ALERT_WEBHOOK_URL` | Discord or Telegram URL (optional) |
| `TRACK_INTERVAL_MIN` | 60 in the free phase, 15 or 30 on the VPS |
| `MAX_GAME_AGE_DAYS` | 30 for discovery, 60 for tracking |

**Costs**

- Free phase: $0. GitHub Free includes $12/month of Actions compute for private repos, enough for one hourly job. Supabase free = 500 MB, read-only once full.
- Paid phase: one small VPS, about $5 to $10/month (prices rose in 2026; check before ordering). A domain is optional, about $10/year.

**Moving to the VPS (when the database hits \~400 MB or around week 5)**

1. Rent a small Linux VPS, install Postgres, Python and Node.
2. `pg_dump` the Supabase database and restore it on the VPS.
3. Copy the repo, set the same environment variables, replace GitHub schedules with cron.
4. Point the dashboard at the new database; turn off the GitHub workflows.

**Risks**

- Explore and search endpoints are undocumented and can change. Keep their parsers isolated in one module each, with a failure alert.
- Rate limits can tighten without notice (badges did in Oct 2026). Throttle and back off; never scrape faster than needed.
- GitHub can delay scheduled runs at busy times, so expect small gaps; metrics use the nearest snapshot.
- Session length and new-players-per-day are estimates, good for comparing games, not exact.

**Optional later**

- [ ] Add search terms for your own niches (e.g. museum, tomb, mummy) if the genre sweep misses games you care about
- [ ] Turn on Discord or Telegram alerts for a saved view

Sources: [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), [Supabase pricing](https://supabase.com/pricing).
