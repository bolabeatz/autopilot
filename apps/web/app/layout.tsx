import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import LoadingBar from "@/components/LoadingBar";
import "./globals.css";

const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
  display: "swap",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
  display: "swap",
});

/** Public origin for share links: explicit override, then Vercel, then Netlify, then localhost. */
function siteOrigin(): string {
  const candidates = [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : null,
    process.env.URL,
    process.env.DEPLOY_PRIME_URL,
  ];
  for (const value of candidates) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    } catch {
      // not a full URL; try the next source
    }
  }
  return "http://localhost:3000";
}

const siteUrl = siteOrigin();

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "Autopilot — set-and-forget orders on Stellar (testnet)",
  description:
    "Autopilot: recurring buys (DCA), limit sell, stop-loss and buy-the-dip on Stellar testnet. Your vault contract enforces every rule. Test funds only; USDC on testnet has no real value.",
  openGraph: {
    type: "website",
    siteName: "Autopilot",
    title: "Autopilot — set-and-forget orders on Stellar (testnet)",
    description:
      "Set the rule. The chain does the rest. DCA, limit sell, stop-loss and buy-the-dip on Stellar testnet. Test funds only; USDC on testnet has no real value.",
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "Autopilot — set-and-forget orders on Stellar (testnet)",
    description:
      "Set the rule. The chain does the rest. Testnet only. Test funds only. USDC on testnet has no real value.",
  },
};

const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("autopilot:theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="light";}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="font-sans">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-ink"
        >
          Skip to main content
        </a>
        <LoadingBar />
        {children}
      </body>
    </html>
  );
}
