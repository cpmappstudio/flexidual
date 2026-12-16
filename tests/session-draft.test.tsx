import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useSessionDraft } from "@/hooks/use-session-draft";

const decode = (value: unknown) =>
  typeof value === "string" ? value : undefined;
const storageError = () => {
  throw new DOMException("Storage unavailable", "SecurityError");
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

test("failed writes restore the newest draft instead of an older browser value", () => {
  const key = "failed-write";
  const view = renderHook(() => useSessionDraft(key, decode));
  act(() => view.result.current.setDraft("Old"));
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(storageError);
  act(() => view.result.current.setDraft("New"));
  view.unmount();
  const reopened = renderHook(() => useSessionDraft(key, decode));
  expect(reopened.result.current.draft).toBe("New");
  write.mockRestore();
  act(() => reopened.result.current.setDraft("Recovered"));
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify("Recovered"));
  reopened.unmount();
  const recovered = renderHook(() => useSessionDraft(key, decode));
  expect(recovered.result.current.draft).toBe("Recovered");
  act(() => recovered.result.current.setDraft(undefined));
});

test("a draft remains recoverable when browser reads fail after a successful write", () => {
  const view = renderHook(() => useSessionDraft("failed-read", decode));
  act(() => view.result.current.setDraft("Keep"));
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(storageError);
  view.unmount();
  const reopened = renderHook(() => useSessionDraft("failed-read", decode));
  expect(reopened.result.current.draft).toBe("Keep");
  act(() => reopened.result.current.setDraft(undefined));
});

test("a failed browser deletion cannot resurrect a saved or discarded draft", () => {
  const key = "failed-delete";
  const view = renderHook(() => useSessionDraft(key, decode));
  act(() => view.result.current.setDraft("Saved"));
  const remove = vi
    .spyOn(Storage.prototype, "removeItem")
    .mockImplementation(storageError);
  act(() => view.result.current.clearDraftIf((value) => value === "Saved"));
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify("Saved"));
  view.unmount();
  const reopened = renderHook(() => useSessionDraft(key, decode));
  expect(reopened.result.current.draft).toBeUndefined();
  remove.mockRestore();
  act(() => reopened.result.current.setDraft(undefined));
  expect(sessionStorage.getItem(key)).toBeNull();
});

test("late cleanup preserves newer memory drafts and keeps keys isolated", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(storageError);
  const first = renderHook(() => useSessionDraft("staff-a:grade", decode));
  act(() => first.result.current.setDraft("First"));
  const lateClear = first.result.current.clearDraftIf;
  first.unmount();
  const reopened = renderHook(() => useSessionDraft("staff-a:grade", decode));
  act(() => reopened.result.current.setDraft("Newer"));
  act(() => lateClear((value) => value === "First"));
  reopened.unmount();
  const other = renderHook(() => useSessionDraft("staff-b:grade", decode));
  expect(other.result.current.draft).toBeUndefined();
  other.unmount();
  const restored = renderHook(() => useSessionDraft("staff-a:grade", decode));
  expect(restored.result.current.draft).toBe("Newer");
  act(() => restored.result.current.setDraft(undefined));
});

test("normal browser removal is respected by the memory mirror", () => {
  const view = renderHook(() => useSessionDraft("browser-clear", decode));
  act(() => view.result.current.setDraft("Old"));
  view.unmount();
  sessionStorage.clear();
  const reopened = renderHook(() => useSessionDraft("browser-clear", decode));
  expect(reopened.result.current.draft).toBeUndefined();
});
