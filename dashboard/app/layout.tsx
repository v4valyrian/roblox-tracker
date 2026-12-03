import type { Metadata } from "next";
import { Inter, Space_Grotesk } from "next/font/google";
import { cookies } from "next/headers";
import { Header } from "@/components/Header";
import { SESSION_COOKIE, isAuthorized } from "@/lib/auth";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const grotesk = Space_Grotesk({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-grotesk" });

export const metadata: Metadata = {
  title: "Trend Tracker",
  description: "A private research dashboard for spotting game trends early",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const jar = await cookies();
  const authed = await isAuthorized(jar.get(SESSION_COOKIE)?.value);
  return (
    <html lang="en" className={`${inter.variable} ${grotesk.variable}`}>
      <body>
        {authed && <Header />}
        {children}
      </body>
    </html>
  );
}
