"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Rising now" },
  { href: "/top", label: "Top & Trending" },
  { href: "/categories", label: "Categories" },
  { href: "/trends", label: "Trends" },
  { href: "/benchmarks", label: "Launch benchmarks" },
  { href: "/settings", label: "Settings" },
];

export function Nav() {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="nav">
      {LINKS.map((l) => {
        const active = l.href === "/" ? path === "/" || path.startsWith("/game") : path.startsWith(l.href);
        return (
          <Link key={l.href} href={l.href} aria-current={active ? "page" : undefined}>
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
