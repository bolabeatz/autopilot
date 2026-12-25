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

export const metadata: Metadata = {
  title: "Autopilot — set-and-forget orders on Stellar (testnet)",
  description:
    "Autopilot: recurring buys (DCA), limit sell, stop-loss and buy-the-dip on Stellar testnet. Your vault contract enforces every rule.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <body className="font-sans">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
        >
          Skip to main content
        </a>
        <LoadingBar />
        {children}
      </body>
    </html>
  );
}
