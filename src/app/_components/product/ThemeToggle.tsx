"use client";

import { useEffect, useSyncExternalStore } from "react";

type Theme = "light" | "dark";
const KEY = "sightline-theme";
const listeners = new Set<() => void>();

function current(): Theme {
  const saved = window.localStorage.getItem(KEY) as Theme | null;
  return saved ?? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  mq.addEventListener("change", cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    mq.removeEventListener("change", cb);
    window.removeEventListener("storage", cb);
  };
}

/** Light/dark toggle. Defaults to the OS preference; choice kept in localStorage. */
export function ThemeToggle() {
  // null on the server and during hydration, then the stored or OS theme.
  const theme = useSyncExternalStore<Theme | null>(subscribe, current, () => null);
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);

  function toggle() {
    const next: Theme = theme === "light" ? "dark" : "light";
    window.localStorage.setItem(KEY, next);
    document.documentElement.dataset.theme = next;
    listeners.forEach((l) => l());
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggle}
      aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
      title="Toggle theme"
    >
      {theme === "light" ? "☾" : "☀"}
    </button>
  );
}
