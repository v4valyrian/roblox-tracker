import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, isAuthorized, passwordConfigured } from "@/lib/auth";

// Every page requires the dashboard password, except the public front page (/welcome).
// Server actions re-check it too (lib/guard.ts).
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/welcome") return NextResponse.next();
  if (pathname === "/login") {
    // Old address: keep bookmarks working.
    const url = request.nextUrl.clone();
    url.pathname = "/welcome";
    return NextResponse.redirect(url);
  }

  if (!passwordConfigured() && process.env.NODE_ENV === "production") {
    return new NextResponse("DASHBOARD_PASSWORD is not set, so the dashboard is locked.", { status: 503 });
  }
  if (await isAuthorized(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.pathname = "/welcome";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)"],
};
