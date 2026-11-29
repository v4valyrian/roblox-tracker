// One definition per metric: label, hover explanation, and how to read it from a row.
// Used by the Rising now table, its filters, saved views and the game page.
// The same filter format is evaluated by the collector for "Notify me of new matches"
// (tracker/views_notify.py): keep the two in sync.

export type Period = "24h" | "7d" | "15d" | "30d" | "first";

export const PERIODS: { id: Period; label: string; short: string; long: string; minDays: number; column: string }[] = [
  { id: "24h", label: "24 hours", short: "24h", long: "the last 24 hours", minDays: 0, column: "growth_24h_pct" },
  { id: "7d", label: "7 days", short: "7d", long: "7 days", minDays: 7, column: "growth_7d_pct" },
  { id: "15d", label: "15 days", short: "15d", long: "15 days", minDays: 15, column: "growth_15d_pct" },
  { id: "30d", label: "30 days", short: "30d", long: "30 days", minDays: 30, column: "growth_30d_pct" },
  { id: "first", label: "Since first seen", short: "since first seen", long: "the time since the tracker found it", minDays: 0, column: "growth_since_first_seen_pct" },
];

export function periodInfo(p: Period) {
  return PERIODS.find((x) => x.id === p) ?? PERIODS[1];
}

export type GameRow = {
  universe_id: number;
  root_place_id: number | null;
  name: string;
  icon_url: string | null;
  genre: string | null;
  creator_name: string | null;
  creator_type: string | null;
  group_member_count: number | null;
  status: string;
  late_bloomer: boolean;
  build_effort: string | null;
  tags: string[];
  formats: string[];
  days_since_created: number | null;
  low_data: boolean;
  ccu: number | null;
  growth_24h_pct: number | null;
  growth_7d_pct: number | null;
  growth_15d_pct: number | null;
  growth_30d_pct: number | null;
  growth_since_first_seen_pct: number | null;
  momentum_pct: number | null;
  from_peak_pct: number | null;
  traffic: string | null;
  peak_vs_avg: number | null;
  like_ratio_pct: number | null;
  favorites_per_1k_visits: number | null;
  est_session_min: number | null;
  days_to_1k: number | null;
  days_to_1k_upper: boolean;
  best_chart_rank_now: number | null;
  best_chart_now: string | null;
  chart_count_now: number;
  charts_now: string | null;
  on_top_earning: boolean;
  on_up_and_coming: boolean;
  creator_other_hits: number | null;
  visits_per_day: number | null;
  new_players_per_day: number | null;
  hours_since_update: number | null;
  pass_count: number;
};

export const GAME_COLUMNS_SQL = `universe_id, root_place_id, name, icon_url, genre, creator_name, creator_type,
  group_member_count, status, late_bloomer, build_effort, tags, formats, days_since_created, low_data, ccu,
  growth_24h_pct, growth_7d_pct, growth_15d_pct, growth_30d_pct, growth_since_first_seen_pct, momentum_pct,
  from_peak_pct, traffic, peak_vs_avg, like_ratio_pct, favorites_per_1k_visits, est_session_min, days_to_1k,
  days_to_1k_upper, best_chart_rank_now, best_chart_now, chart_count_now, charts_now, on_top_earning,
  on_up_and_coming, creator_other_hits, visits_per_day, new_players_per_day, hours_since_update, pass_count`;

export function growthOf(row: GameRow, p: Period): number | null {
  const info = periodInfo(p);
  if (row.low_data && p !== "first") return null;
  if (info.minDays && (row.days_since_created ?? 0) < info.minDays) return null;
  return (row as unknown as Record<string, number | null>)[info.column];
}

/** Numeric metrics you can sort and range-filter on. `key` is used in saved views. */
export type NumMetric = { key: string; label: string; tip: string; get: (r: GameRow, p: Period) => number | null };

export const NUM_METRICS: NumMetric[] = [
  { key: "days", label: "Days since created", tip: TIPS().created, get: (r) => r.days_since_created },
  { key: "ccu", label: "CCU", tip: TIPS().ccu, get: (r) => r.ccu },
  { key: "growth", label: "Growth %", tip: TIPS().growth, get: (r, p) => growthOf(r, p) },
  { key: "momentum", label: "Momentum %", tip: TIPS().momentum, get: (r) => (r.low_data ? null : r.momentum_pct) },
  { key: "frompeak", label: "From peak %", tip: TIPS().frompeak, get: (r) => r.from_peak_pct },
  { key: "likes", label: "Likes %", tip: TIPS().likes, get: (r) => r.like_ratio_pct },
  { key: "favs", label: "Favs / 1k", tip: TIPS().favs, get: (r) => r.favorites_per_1k_visits },
  { key: "session", label: "Session (min)", tip: TIPS().session, get: (r) => r.est_session_min },
  { key: "d1k", label: "Days to 1k", tip: TIPS().d1k, get: (r) => r.days_to_1k },
  { key: "chartrank", label: "Best chart rank", tip: TIPS().charts, get: (r) => r.best_chart_rank_now },
  { key: "visits", label: "Visits / day", tip: TIPS().visits, get: (r) => r.visits_per_day },
  { key: "newplayers", label: "New players / day", tip: TIPS().newplayers, get: (r) => r.new_players_per_day },
  { key: "hits", label: "Studio earlier hits", tip: TIPS().studio, get: (r) => r.creator_other_hits },
  { key: "groupsize", label: "Studio group members", tip: TIPS().studio, get: (r) => r.group_member_count },
  { key: "passes", label: "Game passes", tip: TIPS().passes, get: (r) => r.pass_count },
  { key: "updated", label: "Hours since update", tip: TIPS().updated, get: (r) => r.hours_since_update },
];

export function TIPS() {
  return {
    game: "Name, genre and tags. Purple = a format found automatically, teal = your own tag, yellow = late bloomer (an older game rising again).",
    created: "How long ago the game was created in Roblox Studio. Roblox doesn’t publish a release date, so the real release may be later.",
    ccu: "Concurrent users: how many people are playing the game right now.",
    growth: "How much CCU went up or down over the period you picked. + means more players than back then, − means fewer.",
    momentum: "Is it speeding up right now? Today’s visits compared with its average over the 3 days before. + = speeding up, − = slowing down.",
    frompeak: "How far CCU is below the game’s best moment ever. 0% = at its best right now. −70% = it already crashed.",
    traffic: "Steady = players come on their own. Spiky = short bursts, often from ads or a YouTuber, so check before copying.",
    likes: "Share of votes that are likes: likes ÷ (likes + dislikes).",
    favs: "Favorites per 1,000 visits: how many players liked it enough to save it. Higher = players love it.",
    session: "Estimated minutes per visit. A rough estimate: use it to compare games, not as an exact number.",
    d1k: "Days from creation until it first reached 1,000 CCU. “≤ N” = it was already past 1,000 when the tracker found it.",
    charts: "Its best rank on Roblox’s charts right now and how many charts it’s on. Green “Top Earning” = one of Roblox’s top-earning games.",
    studio: "Who made it: studio size and earlier hits (their other games with 1M+ visits). A solo developer’s first hit is easier to copy than a big studio’s.",
    visits: "Visits in the last 24 hours.",
    newplayers: "How many players got the game’s first (“welcome”) badge yesterday: the closest public sign of how many new players it gets.",
    passes: "How many game passes it sells.",
    updated: "Hours since the developer last published an update.",
  };
}

// ---- filters / saved views --------------------------------------------------------------

export type Range = { min?: number | null; max?: number | null };

export type ViewState = {
  period: Period;
  kind: "" | "new" | "late";
  genre: string;
  format: string; // "f:Label" (auto format) or "t:Tag" (your tag)
  chart: "" | "any" | "up" | "trending" | "earning";
  traffic: "" | "steady" | "nospiky";
  studio: "" | "small" | "big";
  effort: "" | "low" | "medium" | "high" | "unset";
  search: string;
  ranges: Record<string, Range>;
  sort: { key: string; dir: "asc" | "desc" };
};

export const DEFAULT_VIEW: ViewState = {
  period: "7d",
  kind: "",
  genre: "",
  format: "",
  chart: "",
  traffic: "",
  studio: "",
  effort: "",
  search: "",
  // growth % on tiny games is noise (1 → 10 players = +900%), so the default view starts at 100 CCU
  ranges: { ccu: { min: 100 } },
  sort: { key: "growth", dir: "desc" },
};

export const PRESET_VIEWS: { id: string; name: string; view: Partial<ViewState> }[] = [
  { id: "all", name: "All games with 100+ CCU", view: {} },
  { id: "early", name: "Early wave: under 14 days, momentum up", view: { ranges: { days: { max: 14 }, momentum: { min: 1 } } } },
  { id: "late", name: "Late bloomers: old games rising again", view: { kind: "late" } },
  { id: "copy", name: "Copyable: solo dev + low effort", view: { studio: "small", effort: "low" } },
  { id: "money", name: "Makes money: on Top Earning", view: { chart: "earning" } },
];

export function matches(r: GameRow, v: ViewState): boolean {
  if (v.kind === "new" && r.late_bloomer) return false;
  if (v.kind === "late" && !r.late_bloomer) return false;
  if (v.genre && r.genre !== v.genre) return false;
  if (v.format) {
    const [t, label] = [v.format.slice(0, 2), v.format.slice(2)];
    if (t === "f:" && !r.formats.includes(label)) return false;
    if (t === "t:" && !r.tags.includes(label)) return false;
  }
  if (v.chart === "any" && !r.chart_count_now) return false;
  if (v.chart === "up" && !r.on_up_and_coming) return false;
  if (v.chart === "trending" && !(r.charts_now || "").includes("Top Trending")) return false;
  if (v.chart === "earning" && !r.on_top_earning) return false;
  if (v.traffic === "steady" && r.traffic !== "steady") return false;
  if (v.traffic === "nospiky" && r.traffic === "spiky") return false;
  if (v.studio === "small" && r.creator_type === "Group" && (r.group_member_count ?? 0) >= 1000) return false;
  if (v.studio === "big" && !(r.creator_type === "Group" && (r.group_member_count ?? 0) >= 100_000)) return false;
  if (v.effort === "unset" ? r.build_effort : v.effort && r.build_effort !== v.effort) return false;
  if (v.search) {
    const s = v.search.toLowerCase();
    if (!(r.name || "").toLowerCase().includes(s) && !(r.creator_name || "").toLowerCase().includes(s)) return false;
  }
  for (const [key, range] of Object.entries(v.ranges)) {
    if (range.min == null && range.max == null) continue;
    const m = NUM_METRICS.find((x) => x.key === key);
    if (!m) continue;
    const val = m.get(r, v.period);
    if (val == null) return false;
    if (range.min != null && val < range.min) return false;
    if (range.max != null && val > range.max) return false;
  }
  return true;
}
