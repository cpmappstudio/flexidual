"use client";

import { useEffect, useRef, useState } from "react";
import { useHydrated } from "./use-hydrated";

export function useNearViewport<T extends HTMLElement>(enabled = true) {
  const hydrated = useHydrated();
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled || !ref.current || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "150px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [enabled]);
  return {
    ref,
    visible:
      !enabled ||
      visible ||
      (hydrated && typeof IntersectionObserver === "undefined"),
  };
}
