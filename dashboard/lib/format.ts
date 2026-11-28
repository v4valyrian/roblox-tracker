// Number formatting shared by every page.

export const UP = "var(--up)";
export const DOWN = "var(--down)";
export const MUTED = "var(--muted)";

export function int(v: number | null | undefined): string {
  return v == null ? "—" : Math.round(v).toLocaleString("en-US");
}

export function compact(v: number | null | undefined): string {
  if (v == null) return "—";
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (a >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (a >= 1e4) return Math.round(v / 1e3) + "K";
  if (a >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(v));
}

/** ▲ +12% / ▼ −8% / 0% */
export function signedPct(v: number | null | undefined): string {
  if (v == null) return "—";
  const r = Math.round(v);
  if (r === 0) return "0%";
  return (r > 0 ? "▲ +" : "▼ −") + Math.abs(r).toLocaleString("en-US") + "%";
}

export function signColor(v: number | null | undefined): string {
  if (v == null || Math.round(v) === 0) return MUTED;
  return v > 0 ? UP : DOWN;
}

/** From peak: 0% or −35% (never positive) */
export function fromPeak(v: number | null | undefined): string {
  if (v == null) return "—";
  const r = Math.min(0, Math.round(v));
  return r === 0 ? "0%" : "−" + Math.abs(r) + "%";
}

export function fromPeakColor(v: number | null | undefined): string {
  if (v == null) return MUTED;
  if (v >= -20) return UP;
  if (v >= -50) return MUTED;
  return DOWN;
}

export function pct(v: number | null | undefined, digits = 1): string {
  return v == null ? "—" : v.toFixed(digits) + "%";
}

export function num(v: number | null | undefined, digits = 2): string {
  return v == null ? "—" : v.toFixed(digits);
}

export function days(v: number | null | undefined, upper = false): string {
  if (v == null) return "—";
  const d = v < 10 ? v.toFixed(1).replace(/\.0$/, "") : String(Math.round(v));
  return (upper ? "≤ " : "") + d;
}

export function ago(date: string | Date | null | undefined): string {
  if (!date) return "—";
  const ms = Date.now() - new Date(date).getTime();
  const h = ms / 3_600_000;
  if (h < 1) return Math.max(1, Math.round(ms / 60_000)) + " min ago";
  if (h < 48) return Math.round(h) + "h ago";
  return Math.round(h / 24) + " days ago";
}

export function createdLabel(daysOld: number | null | undefined): string {
  if (daysOld == null) return "—";
  if (daysOld < 90) return Math.round(daysOld) + " days";
  const d = new Date(Date.now() - daysOld * 86_400_000);
  return d.toLocaleDateString("en-GB", { month: "short", year: "numeric" });
}

export function initials(name: string | null | undefined): string {
  const words = (name || "?").replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/);
  return (words.slice(0, 2).map((w) => w[0]).join("") || "?").toUpperCase();
}

const TINTS = ["#4F46E5", "#0F766E", "#C11574", "#026AA2", "#067647", "#7A2E0E", "#6941C6", "#B42318", "#155EEF", "#344054"];
export function tint(id: number | string): string {
  const n = typeof id === "number" ? id : [...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0);
  return TINTS[Math.abs(n) % TINTS.length];
}

export function robloxUrl(placeId: number | null | undefined): string {
  return placeId ? `https://www.roblox.com/games/${placeId}` : "https://www.roblox.com/discover";
}
