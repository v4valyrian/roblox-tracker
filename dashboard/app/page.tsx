import { q } from "@/lib/db";
import { GAME_COLUMNS_SQL, type GameRow } from "@/lib/metrics";
import { RisingNow, type SavedView } from "@/components/RisingNow";

export const dynamic = "force-dynamic";

export default async function RisingNowPage({ searchParams }: { searchParams: Promise<{ format?: string }> }) {
  const { format } = await searchParams;
  const [rawRows, live, views, formats, tags] = await Promise.all([
    q<GameRow>(`select ${GAME_COLUMNS_SQL} from v_game_metrics`),
    // your own edits are read live (the metrics view refreshes hourly)
    q<{ universe_id: number; build_effort: string | null; status: string; tags: string[] }>(
      `select g.universe_id, g.build_effort, g.status,
              coalesce(array_agg(t.name order by t.name) filter (where t.name is not null), '{}') as tags
       from games g left join game_tags gt using (universe_id) left join tags t using (tag_id)
       where g.status in ('active', 'pinned') group by 1, 2, 3`),
    q<SavedView>(`select id, name, filters, notify from saved_views order by created_at`),
    q<{ label: string; games: number }>(`select label, games::int from v_formats where kind = 'format' order by games desc`),
    q<{ label: string; games: number }>(`select label, games::int from v_formats where kind = 'tag' order by label`),
  ]);
  const liveById = new Map(live.map((l) => [l.universe_id, l]));
  // the live status wins: a game taken down or dropped since the last hourly refresh disappears now
  const rows = rawRows
    .filter((r) => liveById.has(r.universe_id))
    .map((r) => {
      const l = liveById.get(r.universe_id)!;
      return { ...r, build_effort: l.build_effort, status: l.status, tags: l.tags };
    });
  const genres = [...new Set(rows.map((r) => r.genre).filter(Boolean) as string[])].sort();
  return (
    <main className="page">
      <RisingNow key={format ?? ""} rows={rows} savedViews={views} genres={genres} formats={formats} tags={tags} initialFormat={format ?? ""} />
    </main>
  );
}
