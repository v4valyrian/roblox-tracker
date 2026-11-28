import { initials, tint } from "@/lib/format";

/** Roblox icon when we have one, else coloured initials. */
export function GameIcon({ id, name, url, size }: { id: number; name: string; url?: string | null; size?: "sm" | "lg" }) {
  const cls = "icon" + (size ? " icon-" + size : "");
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className={cls} src={url} alt="" loading="lazy" referrerPolicy="no-referrer" />;
  }
  return (
    <span className={cls} style={{ background: tint(id) }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
