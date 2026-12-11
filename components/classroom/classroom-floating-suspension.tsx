"use client";

import { createContext, useContext, useEffect } from "react";

export const ClassroomFloatingSuspensionContext = createContext<
  (() => () => void) | null
>(null);

export function useClassroomFloatingSuspension(active: boolean) {
  const suspend = useContext(ClassroomFloatingSuspensionContext);

  useEffect(() => {
    if (active) return suspend?.();
  }, [active, suspend]);
}
