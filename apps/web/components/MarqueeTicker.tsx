"use client";

import { useState } from "react";

export default function MarqueeTicker({ items }: { items: string[] }) {
  const [paused, setPaused] = useState(false);

  return (
    <div className="marquee relative border-y border-[#101214] bg-[#101214] py-3 text-white">
      <div className={`marquee-track${paused ? " marquee-paused" : ""}`}>
        {[0, 1].map((copy) => (
          <div
            key={copy}
            className="marquee-group flex shrink-0 items-center gap-8 pr-8"
            aria-hidden={copy === 1 ? "true" : undefined}
          >
            {items.map((item) => (
              <span
                key={item}
                className="flex items-center gap-8 whitespace-nowrap text-sm font-semibold tracking-[-0.01em]"
              >
                {item}
                <span className="text-[#f26a1b]" aria-hidden="true">
                  ✦
                </span>
              </span>
            ))}
          </div>
        ))}
      </div>
      <button
        type="button"
        className="motion-pause btn btn-ghost btn-sm absolute right-3 top-1/2 -translate-y-1/2"
        onClick={() => setPaused((p) => !p)}
      >
        {paused ? "Play ticker" : "Pause ticker"}
      </button>
    </div>
  );
}
