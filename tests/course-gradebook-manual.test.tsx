import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import messages from "@/messages/en.json";
import { CourseGradebookColumnDialog } from "@/components/teaching/classes/course-gradebook-column-dialog";
import {
  CourseGradebookGradeDialog,
  type ManualGradebookColumn,
  type GradebookScore,
} from "@/components/teaching/classes/course-gradebook-grade-dialog";

const state = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  save: vi.fn(),
  record: undefined as
    | FunctionReturnType<typeof api.courseGradebookColumns.get>
    | undefined,
}));
const classId = "course" as Id<"classes">;
const columnId = "manual" as Id<"courseGradebookColumns">;
const studentId = "ana" as Id<"users">;
const periodId = "period" as Id<"academicPeriods">;
const grading = { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 };
const policy = {
  scaleMax: 100,
  decimalPlaces: 2,
  defaultMaxPoints: 20,
  periodGroups: {
    periodId,
    startDate: "2026-11-01",
    endDate: "2027-01-31",
    version: 1,
    timeZone: "America/Bogota",
    groups: [
      {
        id: "first",
        name: "First term",
        endDate: "2026-11-30",
        weightBps: 3000,
      },
      {
        id: "second",
        name: "Second term",
        endDate: "2027-01-31",
        weightBps: 7000,
      },
    ],
  },
};
const weights = {
  weights: [
    { category: "assignment", weightBps: 6000 },
    { category: "quiz", weightBps: 4000 },
    { category: "custom:participation", name: "Participation", weightBps: 0 },
  ],
  institutionalWeights: null,
  overridden: true,
  version: 0,
};
vi.mock("convex/react", () => ({
  useQuery: (
    reference: Parameters<typeof getFunctionName>[0],
    args: unknown,
  ) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(reference)) {
      case "academicSettings:getGradingForCourse":
        return policy;
      case "academicSettings:getGradingWeightsForCourse":
        return weights;
      case "courseGradebookColumns:get":
        return state.record;
      default:
        throw new Error(`Unexpected query ${getFunctionName(reference)}`);
    }
  },
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => {
    switch (getFunctionName(reference)) {
      case "courseGradebookColumns:create":
        return state.create;
      case "courseGradebookColumns:update":
        return state.update;
      case "courseGradebookColumns:remove":
        return state.remove;
      case "courseGradebookColumns:saveGrade":
        return state.save;
      default:
        throw new Error(`Unexpected mutation ${getFunctionName(reference)}`);
    }
  },
}));

const wrap = (children: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
    {children}
  </NextIntlClientProvider>
);
const form = () => screen.getByRole("dialog").querySelector("form")!;
const manualColumn: ManualGradebookColumn = {
  id: columnId,
  manual: true,
  quiz: false,
  title: "Participation",
  category: "custom:participation",
  categoryName: "Participation",
  maxPoints: 20,
  decimalPlaces: 2,
  startAt: 1,
  version: 0,
  grading,
};
const columnDocument = {
  _id: columnId,
  _creationTime: 1,
  classId,
  schoolId: "school" as Id<"schools">,
  title: "Participation",
  category: "custom:participation",
  grading,
  academicPeriodGroup: { periodId, groupId: "first" },
  version: 0,
  operationId: "created",
  createdAt: 1,
  createdBy: studentId,
};
const emptyScore: GradebookScore = {
  points: null,
  version: 0,
  assigned: true,
  hasDraft: false,
  needsReview: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  state.record = undefined;
  state.create.mockResolvedValue(columnId);
  state.save.mockResolvedValue(1);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.spyOn(window, "confirm").mockImplementation(() => {
    throw new Error("Native confirmations must not be used");
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function chooseCategory(name: string) {
  fireEvent.keyDown(
    screen.getByRole("combobox", {
      name: new RegExp(messages.gradebook.manual.category),
    }),
    { key: "Enter" },
  );
  fireEvent.click(await screen.findByRole("option", { name }));
}

test("the plus form defaults to the selected group and creates only a column definition", async () => {
  const onSaved = vi.fn();
  render(
    wrap(
      <CourseGradebookColumnDialog
        classId={classId}
        groupId="second"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    ),
  );
  expect(
    screen.getByRole("combobox", {
      name: new RegExp(messages.gradebook.manual.group),
    }).textContent,
  ).toContain("Second term");
  expect(
    (
      screen.getByLabelText(
        new RegExp(messages.grading.maxPoints),
      ) as HTMLInputElement
    ).value,
  ).toBe("20");
  fireEvent.change(screen.getByLabelText(/^Name/), {
    target: { value: "Oral exercise" },
  });
  await chooseCategory("Assignments");
  fireEvent.submit(form());
  await waitFor(() => expect(state.create).toHaveBeenCalledTimes(1));
  expect(state.create.mock.calls[0][0]).toMatchObject({
    classId,
    title: "Oral exercise",
    category: "assignment",
    maxPoints: 20,
    expectedGrading: grading,
    academicPeriodGroup: { periodId, groupId: "second", version: 1 },
  });
  expect(state.create.mock.calls[0][0]).not.toHaveProperty("studentId");
  expect(state.create.mock.calls[0][0]).not.toHaveProperty("points");
  expect(onSaved).toHaveBeenCalledWith("second");
});

test("custom categories remain selectable and a failed creation preserves the form", async () => {
  state.create.mockRejectedValueOnce(
    new ConvexError("GRADEBOOK_CATEGORY_CHANGED"),
  );
  const onClose = vi.fn();
  render(
    wrap(
      <CourseGradebookColumnDialog
        classId={classId}
        groupId="first"
        onClose={onClose}
        onSaved={vi.fn()}
      />,
    ),
  );
  fireEvent.change(screen.getByLabelText(/^Name/), {
    target: { value: "Class participation" },
  });
  await chooseCategory("Participation");
  fireEvent.submit(form());
  await screen.findByText(messages.gradebook.manual.configurationChanged);
  expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe(
    "Class participation",
  );
  expect(onClose).not.toHaveBeenCalled();
});

test("an existing grade locks the group, category, maximum and deletion but leaves its name editable", () => {
  state.record = { column: columnDocument, locked: true };
  render(
    wrap(
      <CourseGradebookColumnDialog
        classId={classId}
        groupId="first"
        columnId={columnId}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    ),
  );
  expect(screen.getByLabelText(/^Name/).hasAttribute("disabled")).toBe(false);
  expect(
    screen
      .getByLabelText(new RegExp(messages.grading.maxPoints))
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("combobox", {
        name: new RegExp(messages.gradebook.manual.category),
      })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("combobox", {
        name: new RegExp(messages.gradebook.manual.group),
      })
      .hasAttribute("disabled"),
  ).toBe(true);
  for (const button of screen.getAllByRole("button", { name: "Delete" }))
    expect(button.hasAttribute("disabled")).toBe(true);
});

test("a manual score saves an actual zero and comment privately, while blank clears the value", async () => {
  const onClose = vi.fn();
  const view = render(
    wrap(
      <CourseGradebookGradeDialog
        column={manualColumn}
        score={emptyScore}
        studentId={studentId}
        studentName="Ana"
        onClose={onClose}
      />,
    ),
  );
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "0" } });
  fireEvent.change(
    screen.getByLabelText(new RegExp(messages.gradebook.comment)),
    {
      target: { value: "Needs practice" },
    },
  );
  fireEvent.submit(form());
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(state.save.mock.calls[0][0]).toMatchObject({
    columnId,
    studentId,
    points: 0,
    comment: "Needs practice",
    expectedVersion: 0,
    expectedColumnVersion: 0,
  });
  view.unmount();
  render(
    wrap(
      <CourseGradebookGradeDialog
        column={manualColumn}
        score={{ ...emptyScore, points: 0, version: 1 }}
        studentId={studentId}
        studentName="Ana"
        onClose={onClose}
      />,
    ),
  );
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "" } });
  fireEvent.submit(form());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.save.mock.calls[1][0]).toMatchObject({
    points: null,
    expectedVersion: 1,
  });
});

test("invalid scores never save and a failed save preserves both typed fields", async () => {
  state.save.mockRejectedValueOnce(new Error("network unavailable"));
  const onClose = vi.fn();
  render(
    wrap(
      <CourseGradebookGradeDialog
        column={manualColumn}
        score={emptyScore}
        studentId={studentId}
        studentName="Ana"
        onClose={onClose}
      />,
    ),
  );
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "21" } });
  fireEvent.submit(form());
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("spinbutton"), {
    target: { value: "18.5" },
  });
  fireEvent.change(
    screen.getByLabelText(new RegExp(messages.gradebook.comment)),
    {
      target: { value: "Keep this text" },
    },
  );
  fireEvent.submit(form());
  await screen.findByText(messages.gradebook.manual.saveError);
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(
    "18.5",
  );
  expect(
    (
      screen.getByLabelText(
        new RegExp(messages.gradebook.comment),
      ) as HTMLTextAreaElement
    ).value,
  ).toBe("Keep this text");
  expect(onClose).not.toHaveBeenCalled();
});

test("a concurrent edit cannot overwrite local changes and loading the saved version is explicit", () => {
  const props = {
    column: manualColumn,
    score: emptyScore,
    studentId,
    studentName: "Ana",
    onClose: vi.fn(),
  };
  const view = render(wrap(<CourseGradebookGradeDialog {...props} />));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  state.record = {
    column: columnDocument,
    locked: true,
    grade: { points: 15, comment: undefined, version: 1 },
  };
  view.rerender(wrap(<CourseGradebookGradeDialog {...props} />));
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("12");
  expect(screen.getByText(messages.gradebook.manual.changed)).toBeTruthy();
  fireEvent.submit(form());
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: messages.grading.loadCurrent }),
  );
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(
    (screen.getByRole("spinbutton", { hidden: true }) as HTMLInputElement)
      .value,
  ).toBe("12");
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.manual.discardAction,
    }),
  );
  expect(window.confirm).not.toHaveBeenCalled();
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("15");
});

test("column fields clearly identify requirements and a clean form closes immediately", () => {
  const onClose = vi.fn();
  render(
    wrap(
      <CourseGradebookColumnDialog
        classId={classId}
        groupId="first"
        onClose={onClose}
        onSaved={vi.fn()}
      />,
    ),
  );
  const requiredMarkers = screen.getAllByText("*");
  expect(requiredMarkers).toHaveLength(4);
  for (const marker of requiredMarkers)
    expect(marker.classList.contains("text-destructive")).toBe(true);
  expect(screen.getByLabelText(/^Name/).hasAttribute("required")).toBe(true);
  for (const select of screen.getAllByRole("combobox"))
    expect(select.getAttribute("aria-required")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(window.confirm).not.toHaveBeenCalled();
});

test("closing a changed column uses the app confirmation and preserves edits when canceled", () => {
  const onClose = vi.fn();
  render(
    wrap(
      <CourseGradebookColumnDialog
        classId={classId}
        groupId="first"
        onClose={onClose}
        onSaved={vi.fn()}
      />,
    ),
  );
  fireEvent.change(screen.getByLabelText(/^Name/), {
    target: { value: "Keep my column" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe(
    messages.gradebook.manual.keepEditing,
  );
  fireEvent.click(
    screen.getByRole("button", { name: messages.gradebook.manual.keepEditing }),
  );
  expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe(
    "Keep my column",
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(
    screen.getAllByRole("button", { name: messages.common.cancel })[0],
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.manual.discardAction,
    }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(state.create).not.toHaveBeenCalled();
  expect(window.confirm).not.toHaveBeenCalled();
});

test("grade fields are optional and Escape offers to keep both local values", () => {
  const onClose = vi.fn();
  render(
    wrap(
      <CourseGradebookGradeDialog
        column={manualColumn}
        score={emptyScore}
        studentId={studentId}
        studentName="Ana"
        onClose={onClose}
      />,
    ),
  );
  expect(screen.getByRole("spinbutton").hasAttribute("required")).toBe(false);
  expect(screen.getByRole("textbox").hasAttribute("required")).toBe(false);
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Keep my comment" },
  });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: messages.gradebook.manual.keepEditing }),
  );
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("12");
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "Keep my comment",
  );
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.manual.discardAction,
    }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(state.save).not.toHaveBeenCalled();
  expect(window.confirm).not.toHaveBeenCalled();
});

test("empty column deletion also uses the application dialog and waits for confirmation", async () => {
  state.record = { column: columnDocument, locked: false };
  const onClose = vi.fn();
  render(
    wrap(
      <CourseGradebookColumnDialog
        classId={classId}
        groupId="first"
        columnId={columnId}
        onClose={onClose}
        onSaved={vi.fn()}
      />,
    ),
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: messages.common.delete })[0],
  );
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: messages.common.cancel }));
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getAllByRole("button", { name: messages.common.delete })[0],
  );
  fireEvent.click(screen.getByRole("button", { name: messages.common.delete }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(state.remove).toHaveBeenCalledWith({ columnId, expectedVersion: 0 });
  expect(window.confirm).not.toHaveBeenCalled();
});
