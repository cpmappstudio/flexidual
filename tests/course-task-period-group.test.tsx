import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  TaskPeriodGroupField,
  useTaskPeriodGroup,
} from "@/components/teaching/classes/course-task-period-group";
import {
  coursePeriodGroups,
  PERIOD_GROUP_NOW,
} from "./fixtures/academic-period-groups";
import messages from "@/messages/en.json";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

function Fixture(props: Parameters<typeof useTaskPeriodGroup>[0]) {
  const state = useTaskPeriodGroup(props);
  return (
    <>
      <TaskPeriodGroupField state={state} disabled={false} />
      <output data-testid="selection">
        {JSON.stringify(state.selection ?? null)}
      </output>
      <output data-testid="error">{state.error ?? ""}</output>
    </>
  );
}

function fixture(props: Partial<ComponentProps<typeof Fixture>> = {}) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <Fixture
        configuration={coursePeriodGroups()}
        active
        dueAt=""
        availableAt=""
        timeZone="UTC"
        now={PERIOD_GROUP_NOW}
        {...props}
      />
    </NextIntlClientProvider>
  );
}
const selection = () =>
  JSON.parse(screen.getByTestId("selection").textContent!);
function choose(name: string) {
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: new RegExp(name) }));
}

test("the shared control uses deadline, availability, then the current course date", () => {
  const view = render(
    fixture({ dueAt: "2027-01-08T12:00", availableAt: "2027-01-04T12:00" }),
  );
  expect(selection()?.groupId).toBe("second");
  view.rerender(fixture({ availableAt: "2027-01-04T12:00" }));
  expect(selection()?.groupId).toBe("first");
  view.rerender(fixture({ availableAt: "2027-01-08T12:00" }));
  expect(selection()?.groupId).toBe("second");
  view.rerender(fixture());
  expect(selection()?.groupId).toBe("first");
});

test("the course timezone, not the browser or form timezone, decides the civil day", () => {
  const configuration = coursePeriodGroups();
  configuration.timeZone = "America/Bogota";
  const view = render(fixture({ configuration, dueAt: "2027-01-06T02:00" }));
  expect(selection()?.groupId).toBe("first");
  view.rerender(fixture({ configuration, now: Date.UTC(2027, 0, 6, 2) }));
  expect(selection()?.groupId).toBe("first");
});

test("dates outside the period require a manual choice instead of clamping to a group", () => {
  render(fixture({ dueAt: "2027-02-01T12:00" }));
  expect(selection()).toBeNull();
  expect(screen.getByTestId("error").textContent).toBe("required");
  choose("First term");
  expect(selection()?.groupId).toBe("first");
});

test("a cut that only takes a final grade is neither suggested nor offered", () => {
  const configuration = coursePeriodGroups();
  configuration.startDate = "2026-08-19";
  configuration.groups[0].endDate = "2026-12-17";
  render(fixture({ configuration, dueAt: "2026-12-10T12:00" }));
  expect(selection()).toBeNull();
  expect(screen.getByTestId("error").textContent).toBe("required");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(screen.queryByRole("option", { name: /First term/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /Second term/ }));
  expect(selection()?.groupId).toBe("second");
});

test("a manual choice survives subsequent date changes", () => {
  const view = render(fixture({ dueAt: "2027-01-03T12:00" }));
  choose("Second term");
  expect(selection()?.groupId).toBe("second");
  view.rerender(fixture({ dueAt: "2027-01-04T12:00" }));
  expect(selection()?.groupId).toBe("second");
});

test("a changed configuration requires acknowledging the manual choice again", () => {
  const view = render(fixture());
  choose("Second term");
  const configuration = { ...coursePeriodGroups(), version: 1 };
  view.rerender(fixture({ configuration }));
  expect(selection()).toBeNull();
  expect(screen.getByTestId("error").textContent).toBe("changed");
  choose("Second term");
  expect(selection()).toMatchObject({ groupId: "second", version: 1 });
});

test("disabled grouping or non-gradable content does not render an empty layout wrapper", () => {
  const view = render(fixture({ configuration: undefined }));
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(selection()).toBeNull();
  view.rerender(fixture({ active: false }));
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText(messages.grading.periodGroup.label)).toBeNull();
});

test("disabling grouping during a manual draft never silently drops that choice", () => {
  const view = render(fixture());
  choose("Second term");
  view.rerender(fixture({ configuration: undefined }));
  expect(selection()).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(
    messages.grading.periodGroup.changed,
  );
});
