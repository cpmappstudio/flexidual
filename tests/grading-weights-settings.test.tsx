import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import type { Id } from "@/convex/_generated/dataModel";
import {
  GRADING_CATEGORIES,
  MAX_GRADING_CATEGORIES,
  type GradingWeightInputs,
  type GradingWeights,
} from "@/lib/grading-weights";

const state = vi.hoisted(() => ({
  weights: null as GradingWeights | null,
  version: 0,
  update: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: () => ({ weights: state.weights, version: state.version }),
  useMutation: () => state.update,
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ number: (value: number) => String(value) }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { GradingWeightsSettings } from "@/components/settings/grading-weights-settings";
import { CourseGradingWeightsFields } from "@/components/settings/grading-weights-fields";

const props = { schoolId: "school-1" as Id<"schools">, readOnly: false };
const weights: GradingWeights = [
  { category: "quiz", weightBps: 2_000 },
  { category: "assignment", weightBps: 8_000 },
];
const quizInput = () =>
  screen.getByLabelText<HTMLInputElement>("categories.quiz (%)");
const assignmentInput = () =>
  screen.getByLabelText<HTMLInputElement>("categories.assignment (%)");

beforeEach(() => {
  state.weights = null;
  state.version = 0;
  state.update.mockReset().mockResolvedValue(1);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("institutional weights require explicit valid percentages and wait for reactive confirmation", async () => {
  const view = render(<GradingWeightsSettings {...props} />);
  expect(quizInput().value).toBe("");
  fireEvent.change(quizInput(), { target: { value: "20" } });
  fireEvent.change(assignmentInput(), { target: { value: "79" } });
  fireEvent.submit(quizInput().closest("form")!);
  expect(state.update).not.toHaveBeenCalled();
  fireEvent.change(assignmentInput(), { target: { value: "80" } });
  fireEvent.submit(quizInput().closest("form")!);
  await waitFor(() =>
    expect(state.update).toHaveBeenCalledWith({
      schoolId: props.schoolId,
      weights,
      expectedVersion: 0,
      replaceCategories: true,
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "save" }).disabled,
    ).toBe(true),
  );
  expect(quizInput().closest("fieldset")?.disabled).toBe(true);
  state.weights = weights;
  state.version = 1;
  view.rerender(<GradingWeightsSettings {...props} />);
  expect(quizInput().closest("fieldset")?.disabled).toBe(false);
  expect(quizInput().value).toBe("20");
  fireEvent.change(quizInput(), { target: { value: "30" } });
  fireEvent.change(assignmentInput(), { target: { value: "70" } });
  fireEvent.submit(quizInput().closest("form")!);
  await waitFor(() =>
    expect(state.update.mock.calls[1][0].expectedVersion).toBe(1),
  );
});

test("read-only institution settings cannot save weighting changes", () => {
  state.weights = weights;
  render(<GradingWeightsSettings {...props} readOnly />);
  expect(quizInput().closest("fieldset")?.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "save" })).toBeNull();
  fireEvent.submit(quizInput().closest("form")!);
  expect(state.update).not.toHaveBeenCalled();
});

test("a concurrent weight edit preserves local input and requires loading the new version", () => {
  state.weights = weights;
  const view = render(<GradingWeightsSettings {...props} />);
  fireEvent.change(quizInput(), { target: { value: "30" } });
  state.weights = [
    { category: "quiz", weightBps: 4_000 },
    { category: "assignment", weightBps: 6_000 },
  ];
  state.version = 1;
  view.rerender(<GradingWeightsSettings {...props} />);
  expect(screen.getByRole("alert").textContent).toBe("stale");
  expect(quizInput().value).toBe("30");
  fireEvent.submit(quizInput().closest("form")!);
  expect(state.update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "reload" }));
  expect(quizInput().value).toBe("40");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a rejected save keeps the input and can retry without changing its version", async () => {
  state.update.mockRejectedValueOnce(new Error("Unavailable"));
  render(<GradingWeightsSettings {...props} />);
  fireEvent.change(quizInput(), { target: { value: "20" } });
  fireEvent.change(assignmentInput(), { target: { value: "80" } });
  await act(async () => fireEvent.submit(quizInput().closest("form")!));
  expect(quizInput().value).toBe("20");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "save" }).disabled,
  ).toBe(false);
  await act(async () => fireEvent.submit(quizInput().closest("form")!));
  expect(state.update.mock.calls.map(([args]) => args.expectedVersion)).toEqual(
    [0, 0],
  );
});

function CourseFields({ defaults }: { defaults: GradingWeights | null }) {
  const [value, setValue] = useState<GradingWeightInputs | null>(null);
  return (
    <CourseGradingWeightsFields
      value={value}
      institutionalWeights={defaults}
      onChangeAction={setValue}
    />
  );
}

test.each(["institution", "course"])(
  "%s weights use the shared table with a numeric cell for every category",
  (context) => {
    state.weights = weights;
    render(
      context === "institution" ? (
        <GradingWeightsSettings {...props} />
      ) : (
        <CourseFields defaults={weights} />
      ),
    );
    const table = within(screen.getByRole("table", { name: "title" }));
    expect(table.getAllByRole("row")).toHaveLength(
      GRADING_CATEGORIES.length + 2,
    );
    expect(table.getByRole("columnheader", { name: "category" })).toBeTruthy();
    expect(
      table.getByRole("columnheader", { name: "percentage" }),
    ).toBeTruthy();
    for (const category of GRADING_CATEGORIES) {
      const name = `categories.${category} (%)`;
      const row = table.getByRole("rowheader", {
        name: `categories.${category}`,
      });
      expect(within(row).getByRole<HTMLInputElement>("textbox").value).toBe(
        `categories.${category}`,
      );
      const input = table.getByRole<HTMLInputElement>("spinbutton", { name });
      expect(input.min).toBe("0");
      expect(input.max).toBe("100");
      expect(input.step).toBe("0.01");
      expect(input.required).toBe(true);
    }
  },
);

test("courses follow live defaults until overridden and can restore inheritance", () => {
  const view = render(<CourseFields defaults={weights} />);
  expect(quizInput().value).toBe("20");
  expect(quizInput().closest("fieldset")?.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "override" }));
  fireEvent.change(quizInput(), { target: { value: "70" } });
  const next: GradingWeights = [
    { category: "quiz", weightBps: 4_000 },
    { category: "assignment", weightBps: 6_000 },
  ];
  view.rerender(<CourseFields defaults={next} />);
  expect(quizInput().value).toBe("70");
  fireEvent.click(screen.getByRole("checkbox", { name: "override" }));
  expect(quizInput().value).toBe("40");
  expect(assignmentInput().value).toBe("60");
  expect(quizInput().closest("fieldset")?.disabled).toBe(true);
});

test("a course can configure its weights before the institution sets defaults", () => {
  render(<CourseFields defaults={null} />);
  expect(screen.getByText("notConfigured")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "override" }));
  expect(quizInput().value).toBe("");
  expect(quizInput().closest("fieldset")?.disabled).toBe(false);
});

test("the institution can add, name, save and remove custom categories while platform rows stay protected", async () => {
  state.weights = weights;
  render(<GradingWeightsSettings {...props} />);
  expect(screen.queryByRole("button", { name: "removeCategory" })).toBeNull();
  expect(screen.getAllByRole("img", { name: "platformCategory" })).toHaveLength(
    2,
  );
  fireEvent.click(screen.getByRole("button", { name: "addCategory" }));
  const name = screen.getAllByRole<HTMLInputElement>("textbox").at(-1)!;
  expect(document.activeElement).toBe(name);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "save" }).disabled,
  ).toBe(true);
  fireEvent.change(name, { target: { value: "Participation" } });
  const custom = screen
    .getByRole("rowheader", { name: "Participation" })
    .closest("tr")!;
  fireEvent.change(within(custom).getByRole("spinbutton"), {
    target: { value: "10" },
  });
  fireEvent.change(assignmentInput(), { target: { value: "70" } });
  fireEvent.submit(quizInput().closest("form")!);
  await waitFor(() => expect(state.update).toHaveBeenCalledOnce());
  const saved = state.update.mock.calls[0][0].weights as GradingWeights;
  expect(saved).toEqual([
    weights[0],
    { category: "assignment", weightBps: 7_000 },
    {
      category: expect.stringMatching(/^custom:/),
      name: "Participation",
      weightBps: 1_000,
    },
  ]);
});

test("platform names are read-only while their percentages remain editable", () => {
  state.weights = weights;
  render(<GradingWeightsSettings {...props} />);
  const name = screen.getByDisplayValue<HTMLInputElement>("categories.quiz");
  expect(name.readOnly).toBe(true);
  expect(quizInput().readOnly).toBe(false);
  fireEvent.change(name, {
    target: { value: "Class tests" },
  });
  expect(name.value).toBe("categories.quiz");
  expect(screen.queryByRole("button", { name: "removeCategory" })).toBeNull();
  fireEvent.submit(quizInput().closest("form")!);
  expect(state.update).not.toHaveBeenCalled();
});

test("custom names remain editable without changing their identity", async () => {
  state.weights = [
    weights[0],
    { category: "assignment", weightBps: 7_000 },
    { category: "custom:oral", name: "Oral work", weightBps: 1_000 },
  ];
  render(<GradingWeightsSettings {...props} />);
  const name = screen.getByDisplayValue<HTMLInputElement>("Oral work");
  expect(name.readOnly).toBe(false);
  fireEvent.change(name, { target: { value: "Participation" } });
  fireEvent.submit(quizInput().closest("form")!);
  await waitFor(() =>
    expect(state.update).toHaveBeenCalledWith({
      schoolId: props.schoolId,
      weights: [
        weights[0],
        { category: "assignment", weightBps: 7_000 },
        { category: "custom:oral", name: "Participation", weightBps: 1_000 },
      ],
      expectedVersion: 0,
      replaceCategories: true,
    }),
  );
});

test("stored platform aliases do not replace the fixed labels or dirty the form", () => {
  state.weights = [{ ...weights[0], name: "Old alias" }, weights[1]];
  render(<GradingWeightsSettings {...props} />);
  expect(screen.queryByDisplayValue("Old alias")).toBeNull();
  expect(screen.getByDisplayValue("categories.quiz")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "save" }).disabled,
  ).toBe(true);
});

test("the platform seal explains its source on keyboard focus", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  state.weights = weights;
  render(<GradingWeightsSettings {...props} />);
  fireEvent.focus(screen.getAllByRole("img", { name: "platformCategory" })[0]);
  expect((await screen.findByRole("tooltip")).textContent).toBe(
    "platformCategoryTooltip",
  );
});

test("the row limit stays bounded and deleting a zero-weight item remains a real change", () => {
  state.weights = [
    ...weights,
    ...Array.from(
      { length: MAX_GRADING_CATEGORIES - weights.length },
      (_, index) => ({
        category: `custom:item-${index}`,
        name: `Item ${index}`,
        weightBps: 0,
      }),
    ),
  ];
  render(<GradingWeightsSettings {...props} />);
  const add = screen.getByRole<HTMLButtonElement>("button", {
    name: "addCategory",
  });
  expect(add.disabled).toBe(true);
  fireEvent.click(screen.getAllByRole("button", { name: "removeCategory" })[0]);
  expect(add.disabled).toBe(false);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "save" }).disabled,
  ).toBe(false);
});

test("a course can remove template custom items without changing the institution and restore live inheritance", () => {
  const defaults = [
    { category: "quiz", weightBps: 2_000 },
    { category: "assignment", weightBps: 7_000 },
    { category: "custom:oral", name: "Oral work", weightBps: 1_000 },
  ];
  const view = render(<CourseFields defaults={defaults} />);
  expect(
    screen.getByRole("button", { name: "addCategory" }).matches(":disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "override" }));
  fireEvent.click(screen.getByRole("button", { name: "removeCategory" }));
  expect(screen.queryByDisplayValue("Oral work")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByDisplayValue("categories.assignment"),
  );
  expect(defaults).toHaveLength(3);
  view.rerender(
    <CourseFields
      defaults={defaults.map((row) =>
        row.category === "custom:oral" ? { ...row, name: "Speaking" } : row,
      )}
    />,
  );
  expect(screen.queryByDisplayValue("Speaking")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "override" }));
  expect(screen.getByDisplayValue("Speaking")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "removeCategory" }).matches(":disabled"),
  ).toBe(true);
});

test("a category used by manual notes explains why removal was rejected and keeps the edited percentages", async () => {
  state.weights = [
    { category: "quiz", weightBps: 2000 },
    { category: "assignment", weightBps: 7000 },
    {
      category: "custom:participation",
      name: "Participation",
      weightBps: 1000,
    },
  ];
  state.update.mockRejectedValueOnce(
    new ConvexError("GRADING_CATEGORY_IN_USE"),
  );
  render(<GradingWeightsSettings {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "removeCategory" }));
  fireEvent.change(assignmentInput(), { target: { value: "80" } });
  fireEvent.submit(assignmentInput().closest("form")!);
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("gradebook.manual.categoryInUse"),
  );
  expect(assignmentInput().value).toBe("80");
});
