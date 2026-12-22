import type { Metadata } from "next";
import { Archivo, IBM_Plex_Mono } from "next/font/google";
import LoadingBar from "@/components/LoadingBar";
import "./globals.css";

const archivo = Archivo({
  subsets: ["latin"],
  variable: "--font-archivo",
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Autopilot — set-and-forget orders on Stellar (testnet)",
  description:
    "Autopilot: recurring buys (DCA), limit sell, stop-loss and buy-the-dip on Stellar testnet. Your vault contract enforces every rule.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${plexMono.variable}`}>
      <body>
        <LoadingBar />
        {children}
      </body>
    </html>
  );
}
