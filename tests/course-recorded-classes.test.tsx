import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, test, vi } from "vitest";
import { CourseRecordedClasses } from "@/components/teaching/classes/course-recorded-classes";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";

const state = vi.hoisted(() => ({ useQueries: vi.fn(), player: vi.fn() }));
vi.mock("convex/react", () => ({ useQueries: state.useQueries }));
vi.mock("@/components/recording-player-modal", () => ({
  RecordingPlayerModal: (props: { title: string }) => {
    state.player(props);
    return <p>Playing {props.title}</p>;
  },
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const classId = "course-id" as Id<"classes">;
const row = (index: number, durationMs: number | null) => ({
  scheduleId: `recorded-${index}`,
  className: "Algebra",
  start: Date.parse("2026-11-11T14:00:00Z") - index * 86_400_000,
  end: Date.parse("2026-11-11T15:00:00Z") - index * 86_400_000,
  durationMs,
});

function show(page: unknown) {
  state.useQueries.mockImplementation(({ recorded }) =>
    recorded ? { recorded: page } : {},
  );
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <CourseRecordedClasses classId={classId} />
    </NextIntlClientProvider>,
  );
}

test("lists the course's recorded classes with the dashboard table, without repeating the course", async () => {
  show({
    timeZone: "America/Tegucigalpa",
    rows: [row(0, 50 * 60_000), row(1, null)],
    nextCursor: "older",
  });
  const request = state.useQueries.mock.lastCall?.[0].recorded;
  expect(getFunctionName(request.query)).toBe("courseRecordings:list");
  expect(request.args).toEqual({ classId, cursor: null });

  expect(
    screen.getByRole("heading", { level: 2, name: "Recorded classes" }),
  ).toBeTruthy();
  const table = within(screen.getByRole("table"));
  expect(
    table.getAllByRole("columnheader").map((header) => header.textContent),
  ).toEqual(["Date and time", "Duration", "Watch"]);
  expect(
    table
      .getAllByRole("row")
      .slice(1)
      .map((cells) => cells.children[1]?.textContent),
  ).toEqual(["50 min", "—Length not reported"]);

  fireEvent.click(
    table.getByRole("button", {
      name: /^Watch Algebra, Nov 11, 2026, 8:00\s–\s9:00\sAM$/,
    }),
  );
  expect(await screen.findByText("Playing Algebra")).toBeTruthy();
  expect(state.player.mock.lastCall?.[0]).toMatchObject({
    scheduleId: "recorded-0",
    timeZone: "America/Tegucigalpa",
    open: true,
  });
  act(() => state.player.mock.lastCall?.[0].onOpenChange(false));
  expect(screen.queryByText("Playing Algebra")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
  expect(state.useQueries.mock.lastCall?.[0].recorded.args).toEqual({
    classId,
    cursor: "older",
  });
});

test("says when the course has nothing recorded and when it could not load", () => {
  show({ timeZone: "UTC", rows: [], nextCursor: null });
  expect(
    screen.getByText("No classes of this course have been recorded yet."),
  ).toBeTruthy();
  cleanup();
  show(new ConvexError("PERMISSION_DENIED"));
  expect(screen.getByRole("alert").textContent).toBe(
    "Recorded classes could not be loaded.",
  );
});
