"use client";

import { useEffect, useState } from "react";

export function useUnsavedChanges(dirty: boolean) {
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return {
    pendingAction,
    cancelDiscard: () => setPendingAction(null),
    requestDiscard: (action: () => void) => {
      if (dirty) setPendingAction(() => action);
      else action();
    },
  };
}
