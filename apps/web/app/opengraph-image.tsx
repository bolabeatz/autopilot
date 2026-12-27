import { ImageResponse } from "next/og";

export const alt = "Autopilot — set-and-forget orders on Stellar testnet";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Share card for the public link (Open Graph and X/Twitter). Testnet notice is always shown. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "linear-gradient(180deg, #3d9ad0 0%, #79bfe6 40%, #cfe9f7 78%, #ffffff 100%)",
          padding: "72px",
          color: "#161616",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              display: "flex",
              width: 60,
              height: 60,
              borderRadius: 16,
              background: "#161616",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 40,
              color: "#f26a1b",
              lineHeight: 1,
            }}
          >
            ▲
          </div>
          <div style={{ fontSize: 36, fontWeight: 700, letterSpacing: -1 }}>Autopilot</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ fontSize: 84, fontWeight: 800, letterSpacing: -3, lineHeight: 1 }}>Set the rule.</div>
          <div style={{ fontSize: 84, fontWeight: 800, letterSpacing: -3, lineHeight: 1 }}>
            The chain does the rest.
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 28, color: "#1f3443" }}>
            Recurring buys (DCA), limit sell, stop-loss and buy-the-dip on Stellar testnet.
          </div>
          <div style={{ fontSize: 22, color: "#24506d", fontWeight: 600 }}>
            Testnet — test funds only. USDC on testnet has no real value.
          </div>
        </div>
      </div>
    ),
    size,
  );
}
