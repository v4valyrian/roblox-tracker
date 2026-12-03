import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, SESSION_DAYS, expectedSessionValue, safeEqual } from "@/lib/auth";

// The public front page: what this site is, plus the one dashboard password. Kept free of any
// platform name or branding so it can't be mistaken for another site's sign-in page.

export const metadata: Metadata = { title: "Trend Tracker · Private dashboard" };

async function signIn(formData: FormData) {
  "use server";
  const pw = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "/");
  const real = process.env.DASHBOARD_PASSWORD;
  if (!real || !safeEqual(pw, real)) {
    await new Promise((r) => setTimeout(r, 800)); // slow down guessing
    redirect("/welcome?error=1" + (next !== "/" ? `&next=${encodeURIComponent(next)}` : ""));
  }
  const jar = await cookies();
  jar.set(SESSION_COOKIE, (await expectedSessionValue())!, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
  redirect(next.startsWith("/") && !next.startsWith("//") ? next : "/");
}

const FEATURES = [
  { title: "Hourly snapshots", text: "Player counts, rankings and ratings are recorded every hour for each tracked game." },
  { title: "Early signals", text: "Highlights young games whose audience is growing fast, before they peak." },
  { title: "Genre trends", text: "Shows which genres and formats are heating up week over week." },
];

export default async function WelcomePage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const sp = await searchParams;
  const configured = Boolean(process.env.DASHBOARD_PASSWORD);
  return (
    <main className="welcome">
      <section className="welcome-hero">
        <div className="row" style={{ gap: 12 }}>
          <svg width="40" height="40" viewBox="0 0 28 28" aria-hidden="true">
            <rect x="1" y="1" width="26" height="26" rx="7" fill="#2563EB" />
            <path d="M7 19l5-6 4 3 5-7" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="welcome-name">Trend Tracker</span>
        </div>
        <h1 className="welcome-title">A private research dashboard for spotting game trends early.</h1>
        <p className="sub" style={{ maxWidth: 560 }}>
          Trend Tracker follows newly released online games and charts how their audiences grow, so its owner can see
          which ideas are taking off. It is a personal project and is not affiliated with any game platform.
        </p>
        <ul className="welcome-features">
          {FEATURES.map((f) => (
            <li key={f.title} className="card pad">
              <strong>{f.title}</strong>
              <span className="small">{f.text}</span>
            </li>
          ))}
        </ul>
      </section>

      <form action={signIn} className="card welcome-form">
        <h2 style={{ fontSize: 20, margin: 0 }}>Open the dashboard</h2>
        {!configured ? (
          <p className="small" style={{ margin: 0 }}>No DASHBOARD_PASSWORD is set. In local development every page opens without one.</p>
        ) : (
          <>
            <p className="small" style={{ margin: 0 }}>
              Access is limited to the owner. This page only accepts the dashboard&rsquo;s own access code: never type a
              password you use on any other site here.
            </p>
            <div className="field">
              <label htmlFor="password">Dashboard access code</label>
              <input id="password" name="password" type="password" className="inp" required autoComplete="current-password" />
            </div>
            <input type="hidden" name="next" value={sp.next ?? "/"} />
            {sp.error && (
              <p role="alert" style={{ margin: 0, color: "var(--down)", fontSize: 13 }}>
                That access code is not right.
              </p>
            )}
            <button type="submit" className="btn btn-primary" style={{ justifyContent: "center" }}>
              Open dashboard
            </button>
          </>
        )}
      </form>
    </main>
  );
}
