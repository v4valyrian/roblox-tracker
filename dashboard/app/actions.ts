"use server";

// Every write the dashboard can make. Each one checks the login first.
// None of these call Roblox: "+ Track it" just queues a request for the next hourly run.

import { revalidatePath } from "next/cache";
import { q } from "@/lib/db";
import { requireAuth } from "@/lib/guard";

// ---- inbox ---------------------------------------------------------------------------------
export async function markAllRead() {
  await requireAuth();
  await q("update alerts set seen = true where not seen");
  revalidatePath("/", "layout");
}

// ---- tracking ------------------------------------------------------------------------------
export async function requestTrack(universeId: number, pin = false) {
  await requireAuth();
  await q(
    `insert into track_requests (universe_id, pin) values ($1, $2)
     on conflict (universe_id) do update set pin = excluded.pin or track_requests.pin,
       requested_at = now(), processed_at = null, result = null`,
    [universeId, pin],
  );
  revalidatePath("/top");
}

export async function requestTrackByUrl(input: string): Promise<{ ok: boolean; message: string }> {
  await requireAuth();
  const m = input.match(/games\/(\d+)/) ?? input.match(/^\s*(\d+)\s*$/);
  if (!m) return { ok: false, message: "Paste a Roblox game link like roblox.com/games/123456/Name, or a place ID." };
  await q(
    `insert into track_place_requests (place_id) values ($1)
     on conflict (place_id) do update set requested_at = now(), processed_at = null, result = null`,
    [Number(m[1])],
  );
  revalidatePath("/settings");
  return { ok: true, message: "Queued: the next hourly run looks it up and starts tracking it." };
}

export async function setPinned(universeId: number, pinned: boolean) {
  await requireAuth();
  await q(
    `update games set status = case when $2 then 'pinned' else 'active' end where universe_id = $1`,
    [universeId, pinned],
  );
  revalidatePath(`/game/${universeId}`);
}

// ---- your judgement --------------------------------------------------------------------------
export async function setEffort(universeId: number, effort: string) {
  await requireAuth();
  const v = ["low", "medium", "high"].includes(effort) ? effort : null;
  await q("update games set build_effort = $2 where universe_id = $1", [universeId, v]);
  revalidatePath(`/game/${universeId}`);
}

export async function addTag(universeId: number, name: string) {
  await requireAuth();
  const tag = name.trim().slice(0, 40);
  if (!tag) return;
  const rows = await q<{ tag_id: number }>(
    "insert into tags (name) values ($1) on conflict (name) do update set name = excluded.name returning tag_id",
    [tag],
  );
  await q("insert into game_tags (universe_id, tag_id) values ($1, $2) on conflict do nothing", [universeId, rows[0].tag_id]);
  revalidatePath(`/game/${universeId}`);
}

export async function removeTag(universeId: number, name: string) {
  await requireAuth();
  await q(
    "delete from game_tags where universe_id = $1 and tag_id = (select tag_id from tags where name = $2)",
    [universeId, name],
  );
  revalidatePath(`/game/${universeId}`);
}

export async function deleteTag(tagId: number) {
  await requireAuth();
  await q("delete from tags where tag_id = $1", [tagId]);
  revalidatePath("/settings");
}

// ---- trends ----------------------------------------------------------------------------------
export async function setWatched(kind: "format" | "tag", id: number, watched: boolean) {
  await requireAuth();
  if (kind === "format") await q("update formats set watched = $2 where format_id = $1", [id, watched]);
  else await q("update tags set watched = $2 where tag_id = $1", [id, watched]);
  revalidatePath("/trends");
}

export async function setFormatHidden(id: number, hidden: boolean) {
  await requireAuth();
  await q("update formats set hidden = $2 where format_id = $1", [id, hidden]);
  revalidatePath("/trends");
  revalidatePath("/settings");
}

// ---- saved views -----------------------------------------------------------------------------
export async function saveView(name: string, state: unknown, notify = false) {
  await requireAuth();
  const n = name.trim().slice(0, 60);
  if (!n) return;
  await q(
    `insert into saved_views (name, filters, sort, notify) values ($1, $2, null, $3)
     on conflict (name) do update set filters = excluded.filters, notify = excluded.notify, last_match_ids = null`,
    [n, JSON.stringify(state), notify],
  );
  revalidatePath("/");
}

export async function deleteView(id: number) {
  await requireAuth();
  await q("delete from saved_views where id = $1", [id]);
  revalidatePath("/");
}

export async function setViewNotify(id: number, notify: boolean) {
  await requireAuth();
  await q("update saved_views set notify = $2, last_match_ids = case when $2 then null else last_match_ids end where id = $1", [id, notify]);
  revalidatePath("/");
}

// ---- search terms ----------------------------------------------------------------------------
export async function addKeyword(keyword: string) {
  await requireAuth();
  const k = keyword.trim().toLowerCase().slice(0, 40);
  if (!k) return;
  await q("insert into keywords (keyword, niche) values ($1, $1) on conflict (keyword) do update set active = true", [k]);
  revalidatePath("/settings");
}

export async function setKeywordActive(keyword: string, active: boolean) {
  await requireAuth();
  await q("update keywords set active = $2 where keyword = $1", [keyword, active]);
  revalidatePath("/settings");
}
