"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

const memoryDrafts = new Map<
  string,
  { value: string | null; stored: boolean }
>();

export function readSessionDraft(key: string) {
  const backup = memoryDrafts.get(key);
  if (backup && !backup.stored) return backup.value;
  try {
    const value = sessionStorage.getItem(key);
    if (value === null) memoryDrafts.delete(key);
    else memoryDrafts.set(key, { value, stored: true });
    return value;
  } catch {
    return backup?.value ?? null;
  }
}

function writeSessionDraft(key: string, value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
    if (value === null) memoryDrafts.delete(key);
    else memoryDrafts.set(key, { value, stored: true });
  } catch {
    // Keep failed writes, including deletions, authoritative until storage works again.
    memoryDrafts.set(key, { value, stored: false });
  }
}

export function sessionDraftKeys() {
  const keys = new Set(memoryDrafts.keys());
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index);
      if (key) keys.add(key);
    }
  } catch {
    // The in-memory keys still include edits from pages that are no longer mounted.
  }
  return keys;
}

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

const serverSnapshot = () => null;

function decodeStoredDraft<T>(
  raw: string | null,
  decode: (value: unknown) => T | undefined,
) {
  try {
    return decode(JSON.parse(raw ?? "null"));
  } catch {
    return undefined;
  }
}

export function useSessionDraft<T>(
  key: string | undefined,
  decode: (value: unknown) => T | undefined,
) {
  const [state, setState] = useState<{ key: string; draft?: T }>();
  const snapshot = useCallback(
    () => (key ? readSessionDraft(key) : null),
    [key],
  );
  const raw = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const persisted = useMemo(
    () => decodeStoredDraft(raw, decode),
    [raw, decode],
  );
  const draft = state?.key === key ? state?.draft : persisted;

  function setDraft(value: T | undefined) {
    if (!key) return;
    setState({ key, draft: value });
    try {
      writeSessionDraft(
        key,
        value === undefined ? null : JSON.stringify(value),
      );
    } catch {
      // Non-serializable values remain available in the mounted editor.
    }
  }
  function clearDraftIf(matches: (value: T) => boolean) {
    if (!key) return;
    // The editor may have been reopened while the save was in flight.
    const latest = decodeStoredDraft(snapshot(), decode);
    const persistedMatches = latest !== undefined && matches(latest);
    setState((current) => {
      if (current && current.key !== key) return current;
      if (current?.draft !== undefined)
        return matches(current.draft) ? { key } : current;
      return persistedMatches ? { key } : current;
    });
    if (persistedMatches) writeSessionDraft(key, null);
  }

  return { draft, setDraft, clearDraftIf };
}
