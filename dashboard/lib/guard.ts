import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE, isAuthorized } from "@/lib/auth";

/** Server actions call this first: the proxy guards pages, this guards writes. */
export async function requireAuth(): Promise<void> {
  const jar = await cookies();
  if (!(await isAuthorized(jar.get(SESSION_COOKIE)?.value))) {
    throw new Error("Not logged in");
  }
}
