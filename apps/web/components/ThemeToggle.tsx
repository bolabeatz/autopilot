"use client";

import { useEffect, useState } from "react";
import { BTN_GHOST_SM } from "@/lib/ui";

type Theme = "light" | "dark";

function readTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/** Light/dark switch. The chosen theme is saved and applied before paint by the layout script. */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    setTheme(readTheme());
  }, []);

  function toggle() {
    const next: Theme = readTheme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("autopilot:theme", next);
    } catch {
      // storage may be off; the theme still applies for this page view
    }
    setTheme(next);
  }

  return (
    <button type="button" className={BTN_GHOST_SM} onClick={toggle}>
      {theme === "dark" ? "Light mode" : "Dark mode"}
    </button>
  );
}
