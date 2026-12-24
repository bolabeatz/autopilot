"use client";

import { useEffect, useState } from "react";
import { subscribeLoading } from "@/lib/loading";

/** Thin progress bar at the top of the viewport. */
export default function LoadingBar() {
  const [count, setCount] = useState(0);
  const [visible, setVisible] = useState(false);
  const [finishing, setFinishing] = useState(false);

  useEffect(() => subscribeLoading(setCount), []);

  useEffect(() => {
    if (count > 0) {
      setVisible(true);
      setFinishing(false);
      return;
    }
    if (!visible) return;
    setFinishing(true);
    const timer = setTimeout(() => {
      setVisible(false);
      setFinishing(false);
    }, 380);
    return () => clearTimeout(timer);
    // `visible` is only read here; adding it would restart the finish timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  if (!visible) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-50 h-1 bg-ink/10" aria-hidden="true">
      <div className={finishing ? "loadbar-done h-full bg-ink" : "loadbar h-full bg-ink"} />
    </div>
  );
}
