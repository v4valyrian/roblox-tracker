import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, SESSION_DAYS, expectedSessionValue, safeEqual } from "@/lib/auth";

async function login(formData: FormData) {
  "use server";
  const pw = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "/");
  const real = process.env.DASHBOARD_PASSWORD;
  if (!real || !safeEqual(pw, real)) {
    await new Promise((r) => setTimeout(r, 800)); // slow down guessing
    redirect("/login?error=1" + (next !== "/" ? `&next=${encodeURIComponent(next)}` : ""));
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

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const sp = await searchParams;
  const configured = Boolean(process.env.DASHBOARD_PASSWORD);
  return (
    <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <form action={login} className="card" style={{ width: 380, padding: 28, display: "flex", flexDirection: "column", gap: 16 }}>
        <h1 style={{ fontSize: 26 }}>Roblox Tracker</h1>
        {!configured ? (
          <p className="small">No DASHBOARD_PASSWORD is set. In local development every page opens without one.</p>
        ) : (
          <>
            <div className="field">
              <label htmlFor="password">Password</label>
              <input id="password" name="password" type="password" className="inp" autoFocus required autoComplete="current-password" />
            </div>
            <input type="hidden" name="next" value={sp.next ?? "/"} />
            {sp.error && (
              <p role="alert" style={{ margin: 0, color: "var(--down)", fontSize: 13 }}>
                Wrong password.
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
