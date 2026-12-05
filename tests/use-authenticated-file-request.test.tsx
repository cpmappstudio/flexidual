import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useTaskFileRequest } from "@/hooks/use-task-file-request";
import { useAuthenticatedFileRequest } from "@/hooks/use-authenticated-file-request";
const token = vi.hoisted(() => vi.fn());
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ getToken: token }) }));
beforeEach(() => {
  token.mockReset().mockResolvedValue("test-token");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://example.convex.site");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
test("assignment file requests retain their endpoint, authorization and cancellation behavior", async () => {
  const response = new Response("image");
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useTaskFileRequest());
  const controller = new AbortController();
  await act(async () => {
    expect(
      await result.current(
        { id: "file" },
        { method: "GET", signal: controller.signal },
      ),
    ).toBe(response);
  });
  expect(String(fetch.mock.calls[0][0])).toBe(
    "https://example.convex.site/course-task-files?id=file",
  );
  expect(fetch.mock.calls[0][1]).toMatchObject({
    method: "GET",
    signal: controller.signal,
    headers: { Authorization: "Bearer test-token" },
  });
  expect(token).toHaveBeenCalledWith({ template: "convex" });
});
test("quiz image requests retain server error codes and never fetch without authentication", async () => {
  const fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ error: "QUIZ_QUESTIONS_LOCKED" }), {
      status: 400,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() =>
    useAuthenticatedFileRequest("/course-quiz-images"),
  );
  await expect(
    result.current({ classId: "course" }, { method: "POST" }),
  ).rejects.toThrow("QUIZ_QUESTIONS_LOCKED");
  expect(String(fetch.mock.calls[0][0])).toBe(
    "https://example.convex.site/course-quiz-images?classId=course",
  );
  fetch.mockClear();
  token.mockResolvedValue(null);
  await expect(result.current({ id: "file" })).rejects.toThrow(
    "PERMISSION_DENIED",
  );
  expect(fetch).not.toHaveBeenCalled();
});
