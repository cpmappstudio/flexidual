import { useRef } from "react";

/**
 * For dialogs opened from state, which have no trigger of their own to give the
 * focus back to. Without the opener, its tab gets it.
 */
export function useOpenerFocus() {
  const opener = useRef<Element | null>(null);
  const tabPanel = useRef<Element | null>(null);
  return {
    onOpenAutoFocus: () => {
      opener.current = document.activeElement;
      tabPanel.current = opener.current?.closest('[role="tabpanel"]') ?? null;
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      const target = opener.current?.isConnected
        ? opener.current
        : tabPanel.current;
      if (target instanceof HTMLElement) target.focus();
    },
  };
}
