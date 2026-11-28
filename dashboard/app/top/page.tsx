import { q } from "@/lib/db";
import { TopTrending, type ChartRow } from "@/components/TopTrending";

export const dynamic = "force-dynamic";

export default async function TopPage() {
  const [rows, pending] = await Promise.all([
    q<ChartRow>(`select sort_id, sort_name, rank, universe_id, name, days_since_created, ccu, like_ratio_pct,
                        rank_24h_ago, rank_7d_ago, rank_first_seen, ts_24h, ts_7d, ts_first, tracked, icon_url
                 from v_chart_now order by sort_id, rank`),
    q<{ universe_id: number }>(`select universe_id from track_requests where processed_at is null`),
  ]);
  return (
    <main className="page">
      <TopTrending rows={rows} pendingIds={pending.map((p) => p.universe_id)} />
    </main>
  );
}
