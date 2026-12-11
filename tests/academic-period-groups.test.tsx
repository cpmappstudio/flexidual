import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcademicSettings } from "@/components/settings/academic-settings";
import { AcademicPeriodGroupsFields } from "@/components/settings/academic-period-groups-fields";
import { Slider } from "@/components/ui/slider";
import type { AcademicPeriodGroupInput } from "@/lib/academic-period-groups";
import messages from "@/messages/en.json";
import spanish from "@/messages/es.json";
import portuguese from "@/messages/pt-BR.json";

const mocks = vi.hoisted(() => ({
  canManage: true,
  create: vi.fn(),
  update: vi.fn(),
  error: vi.fn(),
  settings: {
    periods: [
      {
        _id: "period",
        name: "2027",
        startDate: "2027-01-01",
        endDate: "2027-01-10",
        groupsVersion: 3,
        groups: [
          {
            id: "first",
            name: "Term 1",
            endDate: "2027-01-05",
            weightBps: 4000,
          },
          {
            id: "second",
            name: "Term 2",
            endDate: "2027-01-10",
            weightBps: 6000,
          },
        ],
      },
    ],
    scheduleStartMinutes: 480,
    scheduleEndMinutes: 1020,
    timeZone: "UTC",
  },
}));

vi.mock("convex/react", () => ({
  useQuery: () => mocks.settings,
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "academicSettings:createPeriod"
      ? mocks.create
      : mocks.update,
}));
vi.mock("@/hooks/use-settings-context", () => ({
  useSettingsContext: () => ({
    context: {
      canViewInstitutionSettings: true,
      canManageInstitution: mocks.canManage,
      institution: { _id: "school", name: "School" },
    },
    isLoading: false,
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.error },
}));
vi.mock("@/components/ui/calendar", () => ({
  Calendar: ({
    onSelect,
  }: {
    onSelect: (range: { from: Date; to: Date }) => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() =>
          onSelect({ from: new Date(2027, 0, 1), to: new Date(2027, 0, 10) })
        }
      >
        Choose test dates
      </button>
      <button
        type="button"
        onClick={() =>
          onSelect({ from: new Date(2027, 0, 1), to: new Date(2027, 0, 20) })
        }
      >
        Extend test dates
      </button>
    </>
  ),
}));

beforeEach(() => {
  mocks.canManage = true;
  mocks.create.mockReset().mockResolvedValue("new-period");
  mocks.update.mockReset().mockResolvedValue(null);
  mocks.error.mockReset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = messages.settings.academic;
const g = t.groups;
const wrap = (children: ReactNode) =>
  render(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone="America/Los_Angeles"
    >
      {children}
    </NextIntlClientProvider>,
  );

function Fixture({ endDate = "2027-01-10" }: { endDate?: string }) {
  const [value, setValue] = useState<AcademicPeriodGroupInput[] | null>(null);
  return (
    <>
      <AcademicPeriodGroupsFields
        startDate="2027-01-01"
        endDate={endDate}
        value={value}
        onChangeAction={setValue}
      />
      <output data-testid="draft">{JSON.stringify(value)}</output>
    </>
  );
}

const draft = () =>
  JSON.parse(
    screen.getByTestId("draft").textContent!,
  ) as AcademicPeriodGroupInput[];
const countInput = () => screen.getByLabelText(g.count) as HTMLInputElement;

test("every language has the same grouping messages", () => {
  for (const translated of [spanish, portuguese])
    expect(Object.keys(translated.settings.academic.groups).sort()).toEqual(
      Object.keys(g).sort(),
    );
});

test("grouping starts disabled and a count creates exactly n ranges and n minus one thumbs", () => {
  wrap(<Fixture />);
  expect(
    screen.getByRole("radio", { name: g.none }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: g.enabled }));
  fireEvent.change(countInput(), { target: { value: "3" } });
  expect(screen.getAllByRole("slider")).toHaveLength(2);
  expect(draft().map((group) => group.endDate)).toEqual([
    "2027-01-03",
    "2027-01-06",
    "2027-01-10",
  ]);
  expect(draft().map((group) => group.percentage)).toEqual([
    "33.34",
    "33.33",
    "33.33",
  ]);
  expect(screen.getByText("Total: 100%")).toBeTruthy();
});

test("the real Base UI slider changes the shared dates by keyboard and cannot cross another boundary", async () => {
  wrap(<Fixture />);
  fireEvent.click(screen.getByRole("radio", { name: g.enabled }));
  fireEvent.change(countInput(), { target: { value: "3" } });
  const sliders = screen.getAllByRole("slider");
  act(() => sliders[0].focus());
  fireEvent.keyDown(sliders[0], { key: "ArrowRight" });
  await waitFor(() => expect(draft()[0].endDate).toBe("2027-01-04"));
  expect(sliders[0].getAttribute("aria-valuetext")).toBe("Jan 4, 2027");
  expect(screen.getByText("Jan 5, 2027")).toBeTruthy();
  fireEvent.keyDown(sliders[0], { key: "End" });
  await waitFor(() => expect(draft()[0].endDate).toBe("2027-01-05"));
  expect(draft()[1].endDate).toBe("2027-01-06");
  fireEvent.keyDown(sliders[0], { key: "Home" });
  await waitFor(() => expect(draft()[0].endDate).toBe("2027-01-01"));
});

test("date inputs and sliders stay synchronized while names and percentages remain untouched", () => {
  wrap(<Fixture />);
  fireEvent.click(screen.getByRole("radio", { name: g.enabled }));
  const id = draft()[0].id;
  fireEvent.change(screen.getByLabelText("Name of group 1"), {
    target: { value: "First term" },
  });
  fireEvent.change(screen.getByDisplayValue("2027-01-05"), {
    target: { value: "2027-01-04" },
  });
  expect(draft()[0]).toMatchObject({
    id,
    name: "First term",
    percentage: "50",
  });
  expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("4");
  expect(screen.getByText("Jan 5, 2027")).toBeTruthy();
  fireEvent.change(screen.getByDisplayValue("2027-01-04"), {
    target: { value: "2027-01-10" },
  });
  expect(draft()[0].endDate).toBe("2027-01-04");
});

test("the count supports incomplete typing and rejects more groups than days", () => {
  wrap(<Fixture />);
  fireEvent.click(screen.getByRole("radio", { name: g.enabled }));
  fireEvent.change(countInput(), { target: { value: "" } });
  expect(countInput().value).toBe("");
  expect(countInput().validity.valueMissing).toBe(true);
  fireEvent.change(countInput(), { target: { value: "11" } });
  expect(countInput().validity.rangeOverflow).toBe(true);
  expect(draft()).toHaveLength(2);
  fireEvent.change(countInput(), { target: { value: "3" } });
  expect(draft()).toHaveLength(3);
  fireEvent.click(screen.getByRole("radio", { name: g.none }));
  expect(screen.getByTestId("draft").textContent).toBe("null");
  expect(screen.queryByRole("slider")).toBeNull();
});

test("a two-day period has two fixed one-day groups without an invalid slider range", () => {
  wrap(<Fixture endDate="2027-01-02" />);
  fireEvent.click(screen.getByRole("radio", { name: g.enabled }));
  expect(draft().map((group) => group.endDate)).toEqual([
    "2027-01-01",
    "2027-01-02",
  ]);
  expect(screen.queryByRole("slider")).toBeNull();
});

test.each([30, [30]])(
  "the shared slider supports a single scalar or array value: %j",
  (value) => {
    wrap(<Slider defaultValue={value} getAriaLabel={() => "Value"} />);
    expect(screen.getAllByRole("slider")).toHaveLength(1);
    expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("30");
  },
);

test("multiple thumbs retain their values and labels through SSR and hydration", async () => {
  const slider = (
    <Slider
      value={[3, 6]}
      min={1}
      max={9}
      getAriaLabel={(index) => `Boundary ${index + 1}`}
    />
  );
  const container = document.createElement("div");
  container.innerHTML = renderToString(slider);
  document.body.append(container);
  const inputs = () =>
    Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="range"]'),
    );
  expect(inputs().map((input) => input.value)).toEqual(["3", "6"]);
  const errors = vi.fn();
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(container, slider, { onRecoverableError: errors });
  });
  expect(inputs().map((input) => input.value)).toEqual(["3", "6"]);
  expect(inputs().map((input) => input.getAttribute("aria-label"))).toEqual([
    "Boundary 1",
    "Boundary 2",
  ]);
  expect(errors).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  container.remove();
});

test("creation saves the grouping configuration and blocks an incorrect total", async () => {
  wrap(<AcademicSettings />);
  fireEvent.click(screen.getByRole("button", { name: t.addPeriod }));
  fireEvent.change(screen.getByLabelText(t.name), {
    target: { value: "New period" },
  });
  expect(
    (screen.getByRole("radio", { name: g.enabled }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: t.selectDates }));
  fireEvent.click(screen.getByRole("button", { name: "Choose test dates" }));
  fireEvent.click(screen.getByRole("radio", { name: g.enabled }));
  const percent = screen.getByLabelText("Percentage of Group 1");
  fireEvent.change(percent, { target: { value: "40" } });
  const form = screen.getByLabelText(t.name).closest("form")!;
  fireEvent.submit(form);
  expect(mocks.create).not.toHaveBeenCalled();
  fireEvent.change(percent, { target: { value: "50" } });
  fireEvent.submit(form);
  await waitFor(() =>
    expect(mocks.create).toHaveBeenCalledWith({
      schoolId: "school",
      name: "New period",
      startDate: "2027-01-01",
      endDate: "2027-01-10",
      groups: [
        {
          id: expect.any(String),
          name: "Group 1",
          endDate: "2027-01-05",
          weightBps: 5000,
        },
        {
          id: expect.any(String),
          name: "Group 2",
          endDate: "2027-01-10",
          weightBps: 5000,
        },
      ],
    }),
  );
});

test("editing reloads saved groups and sends their version when disabling grouping", async () => {
  wrap(<AcademicSettings />);
  fireEvent.keyDown(
    screen.getByRole("button", { name: `${t.actions}: 2027` }),
    {
      key: "Enter",
    },
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: messages.common.edit }),
  );
  expect(
    (screen.getByLabelText("Percentage of Term 1") as HTMLInputElement).value,
  ).toBe("40");
  fireEvent.click(screen.getByRole("radio", { name: g.none }));
  fireEvent.submit(screen.getByLabelText(t.name).closest("form")!);
  await waitFor(() =>
    expect(mocks.update).toHaveBeenCalledWith({
      id: "period",
      expectedGroupsVersion: 3,
      name: "2027",
      startDate: "2027-01-01",
      endDate: "2027-01-10",
      groups: null,
    }),
  );
});

test("changing the parent date range redistributes boundaries without resetting names or weights", async () => {
  wrap(<AcademicSettings />);
  fireEvent.keyDown(
    screen.getByRole("button", { name: `${t.actions}: 2027` }),
    {
      key: "Enter",
    },
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: messages.common.edit }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Jan 1, 2027.*Jan 10, 2027/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Extend test dates" }));
  expect(
    (screen.getByLabelText("Percentage of Term 1") as HTMLInputElement).value,
  ).toBe("40");
  fireEvent.submit(screen.getByLabelText(t.name).closest("form")!);
  await waitFor(() =>
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: "2027-01-01",
        endDate: "2027-01-20",
        groups: [
          {
            id: "first",
            name: "Term 1",
            endDate: "2027-01-10",
            weightBps: 4000,
          },
          {
            id: "second",
            name: "Term 2",
            endDate: "2027-01-20",
            weightBps: 6000,
          },
        ],
      }),
    ),
  );
});

test("a version conflict keeps the draft open and explains how to reload", async () => {
  mocks.update.mockRejectedValue(new Error("ACADEMIC_PERIOD_GROUPS_CHANGED"));
  wrap(<AcademicSettings />);
  fireEvent.keyDown(
    screen.getByRole("button", { name: `${t.actions}: 2027` }),
    {
      key: "Enter",
    },
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: messages.common.edit }),
  );
  fireEvent.submit(screen.getByLabelText(t.name).closest("form")!);
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(g.changed));
  expect(screen.getByRole("dialog", { name: t.editPeriod })).toBeTruthy();
  expect(
    (screen.getByLabelText("Name of group 1") as HTMLInputElement).value,
  ).toBe("Term 1");
});

test("a rejected removal restores saved group identities so the editor remains usable", async () => {
  mocks.update.mockRejectedValue(new Error("ACADEMIC_PERIOD_GROUP_IN_USE"));
  wrap(<AcademicSettings />);
  fireEvent.keyDown(
    screen.getByRole("button", { name: `${t.actions}: 2027` }),
    {
      key: "Enter",
    },
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: messages.common.edit }),
  );
  fireEvent.click(screen.getByRole("radio", { name: g.none }));
  fireEvent.submit(screen.getByLabelText(t.name).closest("form")!);
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(g.inUse));
  expect(
    (screen.getByLabelText("Name of group 1") as HTMLInputElement).value,
  ).toBe("Term 1");
  expect(
    (screen.getByLabelText("Percentage of Term 1") as HTMLInputElement).value,
  ).toBe("40");
});

test("read-only settings show the group count without offering edits", () => {
  mocks.canManage = false;
  wrap(<AcademicSettings />);
  expect(screen.getByRole("columnheader", { name: g.column })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "2" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: t.addPeriod })).toBeNull();
  expect(
    screen.queryByRole("button", { name: `${t.actions}: 2027` }),
  ).toBeNull();
});
