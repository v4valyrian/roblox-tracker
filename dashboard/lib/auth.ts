// Password protection: one shared password (DASHBOARD_PASSWORD). After login the browser keeps a
// cookie holding an HMAC derived from the password, so changing the password logs everyone out.
// Works in both the Node and edge runtimes (Web Crypto only).

export const SESSION_COOKIE = "rt_session";
export const SESSION_DAYS = 30;

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function passwordConfigured(): boolean {
  return Boolean(process.env.DASHBOARD_PASSWORD);
}

/** The cookie value a logged-in browser holds, or null when no password is set. */
export async function expectedSessionValue(): Promise<string | null> {
  const pw = process.env.DASHBOARD_PASSWORD;
  if (!pw) return null;
  return hmacHex(pw, "roblox-tracker-session-v1");
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True if the cookie value is valid (or if no password is set in local development). */
export async function isAuthorized(cookieValue: string | undefined): Promise<boolean> {
  const expected = await expectedSessionValue();
  if (expected === null) return process.env.NODE_ENV !== "production";
  return Boolean(cookieValue) && safeEqual(cookieValue!, expected);
}
