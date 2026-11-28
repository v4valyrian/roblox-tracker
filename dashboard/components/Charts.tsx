// Small server-rendered SVG charts (no chart library needed).

import { compact } from "@/lib/format";

export type Pt = { t: number; v: number };
export type Marker = { t: number; label: string; color: string };

const H = 240;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  return Math.ceil((v * 1.1) / p) * p;
}

export function LineChart({
  series, markers = [], height = H, invert = false, yLabel = compact, from, to, ariaLabel,
}: {
  series: { name: string; color: string; pts: Pt[]; dashed?: boolean }[];
  markers?: Marker[];
  height?: number;
  invert?: boolean; // for ranks: 1 at the top
  yLabel?: (v: number) => string;
  from: number;
  to: number;
  ariaLabel: string;
}) {
  const all = series.flatMap((s) => s.pts.map((p) => p.v));
  if (all.length === 0) return <div className="empty" style={{ height }}>Not enough history yet.</div>;
  const lo = invert ? 1 : 0;
  const hi = invert ? Math.max(10, Math.max(...all)) : niceMax(Math.max(...all));
  const x = (t: number) => ((t - from) / Math.max(1, to - from)) * 1000;
  const y = (v: number) => {
    const f = (v - lo) / Math.max(1e-9, hi - lo);
    return invert ? 10 + f * (height - 20) : height - 10 - f * (height - 20);
  };
  const ticks = invert ? [1, Math.round(hi / 2), hi] : [0, hi / 2, hi];
  const days = Math.max(1, Math.round((to - from) / 86_400_000));
  const xTicks = Array.from({ length: Math.min(7, days) + 1 }, (_, i) => from + ((to - from) * i) / Math.min(7, days));

  return (
    <div>
      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ position: "relative", width: 44, height, flex: "none", fontSize: 11, color: "var(--faint)", textAlign: "right" }}>
          {ticks.map((v) => (
            <span key={v} style={{ position: "absolute", right: 0, top: y(v) - 7 }}>{invert ? "#" + v : yLabel(v)}</span>
          ))}
        </div>
        <div style={{ position: "relative", flex: 1, minWidth: 0, height }}>
          <svg viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" role="img" aria-label={ariaLabel} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
            {ticks.map((v) => <line key={v} x1="0" x2="1000" y1={y(v)} y2={y(v)} stroke="#EEF0F3" vectorEffect="non-scaling-stroke" />)}
            {series.map((s) => {
              const pts = s.pts.filter((p) => p.t >= from && p.t <= to);
              if (pts.length === 0) return null;
              const d = "M" + pts.map((p) => `${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" L");
              return (
                <g key={s.name}>
                  {!invert && series.length === 1 && <path d={`${d} L${x(pts[pts.length - 1].t).toFixed(1)} ${height - 10} L${x(pts[0].t).toFixed(1)} ${height - 10} Z`} fill={s.color} fillOpacity="0.08" />}
                  <path d={d} fill="none" stroke={s.color} strokeWidth="2.25" strokeDasharray={s.dashed ? "5 4" : undefined} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                  {pts.length === 1 && <circle cx={x(pts[0].t)} cy={y(pts[0].v)} r="4" fill={s.color} />}
                </g>
              );
            })}
            {markers.filter((m) => m.t >= from && m.t <= to).map((m, i) => (
              <line key={i} x1={x(m.t)} x2={x(m.t)} y1="0" y2={height} stroke={m.color} strokeDasharray="4 4" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          {markers.filter((m) => m.t >= from && m.t <= to).slice(-6).map((m, i) => {
            const left = x(m.t) / 10;
            return (
              <span key={i} title={m.label} style={{ position: "absolute", top: 2 + (i % 3) * 22, left: left > 80 ? undefined : `${left}%`, right: left > 80 ? `${100 - left}%` : undefined,
                fontSize: 11, fontWeight: 600, color: "#fff", background: m.color, borderRadius: 6, padding: "2px 6px", whiteSpace: "nowrap", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>
                {m.label}
              </span>
            );
          })}
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", paddingLeft: 54, fontSize: 11, color: "var(--faint)", marginTop: 6 }}>
        {xTicks.map((t) => (
          <span key={t}>{new Date(t).toLocaleString("en-GB", days <= 1 ? { hour: "2-digit", minute: "2-digit", timeZone: "UTC" } : { day: "numeric", month: "short", timeZone: "UTC" })}</span>
        ))}
      </div>
    </div>
  );
}

export function Bars({ items, ariaLabel }: { items: { label: string; value: number }[]; ariaLabel: string }) {
  if (items.length === 0) return <div className="empty" style={{ height: 150 }}>Needs a couple of days of history.</div>;
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <div>
      <div role="img" aria-label={ariaLabel} style={{ display: "flex", alignItems: "flex-end", gap: 10, height: 150, borderBottom: "1px solid var(--input)" }}>
        {items.map((it, i) => (
          <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", gap: 4, height: "100%" }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text-2)" }}>{compact(it.value)}</span>
            <div style={{ width: "100%", height: Math.max(3, Math.round((it.value / max) * 120)), background: "var(--accent)", opacity: i === items.length - 1 ? 1 : 0.55, borderRadius: "5px 5px 0 0" }} />
          </div>
        ))}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--faint)", marginTop: 6 }}>
        <span>{items[0].label}</span>
        <span>{items[items.length - 1].label}</span>
      </div>
    </div>
  );
}
