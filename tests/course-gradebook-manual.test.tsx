import {
  act,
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
import { hasGradebookGradeDraft } from "@/hooks/use-gradebook-grade-draft";
import { CourseGradebookColumnDialog } from "@/components/teaching/classes/course-gradebook-column-dialog";
import {
  CourseGradebookGradeEditor,
  type ManualGradebookColumn,
  type GradebookScore,
} from "@/components/teaching/classes/course-gradebook-grade-editor";

const auth = vi.hoisted(() => ({ userId: "teacher-a" }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth }));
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
    startDate: "2027-01-01",
    endDate: "2027-01-31",
    version: 1,
    timeZone: "America/Bogota",
    groups: [
      {
        id: "first",
        name: "First term",
        endDate: "2027-01-15",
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
  sessionStorage.clear();
  auth.userId = "teacher-a";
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

const inlineGrade = (score = emptyScore, column = manualColumn) =>
  wrap(
    <CourseGradebookGradeEditor
      column={column}
      score={score}
      studentId={studentId}
      studentName="Ana"
    />,
  );
const inlineForm = () => screen.getByRole("spinbutton").closest("form")!;

test("inline grading saves on blur, keeps zero and comments, and waits for subscription confirmation", async () => {
  const initial = { ...emptyScore, comment: "Existing comment" };
  const view = render(inlineGrade(initial));
  const input = screen.getByRole("spinbutton") as HTMLInputElement;
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.change(input, { target: { value: "0" } });
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.blur(input);
  fireEvent.submit(inlineForm());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  expect(state.save.mock.calls[0][0]).toMatchObject({
    columnId,
    studentId,
    points: 0,
    comment: "Existing comment",
    expectedVersion: 0,
    expectedColumnVersion: 0,
  });
  await waitFor(() => expect(input.getAttribute("aria-busy")).toBe("true"));
  expect(input.value).toBe("0");
  expect(input.readOnly).toBe(true);
  view.rerender(inlineGrade({ ...initial, points: 0, version: 1 }));
  expect(input.readOnly).toBe(false);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.submit(inlineForm());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.save.mock.calls[1][0]).toMatchObject({
    points: null,
    expectedVersion: 1,
    comment: "Existing comment",
  });
});

test.each([
  [0, "12", "12.5"],
  [1, "12.5", "12.55"],
  [2, "12.55", "12.555"],
])(
  "inline grades enforce %s configured decimal places without rounding",
  async (decimals, valid, invalid) => {
    render(
      inlineGrade(emptyScore, {
        ...manualColumn,
        decimalPlaces: decimals,
        grading: { ...grading, decimalPlaces: decimals },
      }),
    );
    const input = screen.getByRole("spinbutton");
    expect(input.getAttribute("step")).toBe(String(10 ** -decimals));
    for (const value of [invalid, "-1", "21"]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
      fireEvent.submit(inlineForm());
      expect(state.save).not.toHaveBeenCalled();
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByRole("alert").textContent).toContain(
        "Enter a grade from 0 to 20, " +
          [
            "with no decimal places.",
            "with up to one decimal place.",
            "with up to 2 decimal places.",
          ][decimals],
      );
    }
    fireEvent.change(input, { target: { value: valid } });
    fireEvent.submit(inlineForm());
    await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
    expect(state.save.mock.calls[0][0].points).toBe(Number(valid));
  },
);

test("failed inline saves retain the value and retry with the same operation", async () => {
  state.save.mockRejectedValueOnce(new Error("offline"));
  render(inlineGrade());
  const input = screen.getByRole("spinbutton") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "18.5" } });
  fireEvent.blur(input);
  await screen.findByText(messages.gradebook.manual.saveError);
  expect(input.value).toBe("18.5");
  expect(input.readOnly).toBe(false);
  fireEvent.submit(inlineForm());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.save.mock.calls[1][0]).toEqual(state.save.mock.calls[0][0]);
});

test("inline grades refresh server values until edited, then reject concurrent grade and column changes", async () => {
  const view = render(inlineGrade());
  const latest = {
    ...emptyScore,
    points: 15,
    version: 1,
    comment: "Saved elsewhere",
  };
  view.rerender(inlineGrade(latest));
  const input = screen.getByRole("spinbutton") as HTMLInputElement;
  expect(input.value).toBe("15");
  fireEvent.change(input, { target: { value: "12" } });
  view.rerender(inlineGrade({ ...latest, points: 17, version: 2 }));
  expect(input.value).toBe("12");
  expect(screen.getByText(messages.gradebook.manual.changed)).toBeTruthy();
  fireEvent.blur(input);
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: messages.grading.loadCurrent }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.manual.discardAction,
    }),
  );
  expect(input.value).toBe("17");
  fireEvent.change(input, { target: { value: "13" } });
  view.rerender(
    inlineGrade(
      { ...latest, points: 17, version: 2 },
      { ...manualColumn, version: 1 },
    ),
  );
  fireEvent.submit(inlineForm());
  expect(state.save).not.toHaveBeenCalled();
  expect(input.value).toBe("13");
});

test("returning an inline grade to its original value avoids a save and allows server refreshes", () => {
  const initial = { ...emptyScore, points: 10 };
  const view = render(inlineGrade(initial));
  const input = screen.getByRole("spinbutton") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "11" } });
  fireEvent.change(input, { target: { value: "10" } });
  fireEvent.blur(input);
  expect(state.save).not.toHaveBeenCalled();
  view.rerender(inlineGrade({ ...initial, points: 14, version: 1 }));
  expect(input.value).toBe("14");
});

test.each(["12", "0", ""])(
  "failed manual edits survive leaving the course and retry unchanged: %s",
  async (points) => {
    const initial = {
      ...emptyScore,
      points: 10,
      version: 2,
      comment: "Keep this comment",
    };
    state.save.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(3);
    const view = render(inlineGrade(initial));
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: points },
    });
    fireEvent.blur(screen.getByRole("spinbutton"));
    await screen.findByText(messages.gradebook.manual.saveError);
    const request = state.save.mock.calls[0][0];
    view.unmount();
    const reopened = render(inlineGrade(initial));
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(
      points,
    );
    fireEvent.submit(inlineForm());
    await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
    expect(state.save.mock.calls[1][0]).toEqual(request);
    await waitFor(() => expect(sessionStorage.length).toBe(0));
    reopened.rerender(
      inlineGrade({
        ...initial,
        points: points === "" ? null : Number(points),
        version: 3,
      }),
    );
    expect((screen.getByRole("spinbutton") as HTMLInputElement).readOnly).toBe(
      false,
    );
  },
);

test("restored manual edits retain version checks and can be explicitly discarded", () => {
  const initial = { ...emptyScore, points: 10, version: 2 };
  const view = render(inlineGrade(initial));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  view.unmount();
  render(inlineGrade({ ...initial, points: 13, version: 3 }));
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("12");
  expect(screen.getByText(messages.gradebook.manual.changed)).toBeTruthy();
  fireEvent.submit(inlineForm());
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: messages.grading.loadCurrent }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.manual.discardAction,
    }),
  );
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("13");
  expect(sessionStorage.length).toBe(0);
});

test.each([false, true])(
  "manual drafts survive storage failure and clear after retry; reads blocked: %s",
  async (blockedReads) => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    state.save.mockRejectedValueOnce(new Error("offline"));
    const initial = { ...emptyScore, points: 10, version: 2 };
    const view = render(inlineGrade(initial));
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "12" },
    });
    fireEvent.blur(screen.getByRole("spinbutton"));
    await screen.findByText(messages.gradebook.manual.saveError);
    const request = state.save.mock.calls[0][0];
    expect(sessionStorage.length).toBe(0);
    if (blockedReads) {
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new DOMException("Storage blocked", "SecurityError");
      });
      vi.spyOn(Storage.prototype, "length", "get").mockImplementation(() => {
        throw new DOMException("Storage blocked", "SecurityError");
      });
    }
    view.unmount();
    const hasDraft = () =>
      hasGradebookGradeDraft(
        "teacher-a",
        new Set([columnId]),
        new Set([studentId]),
      );
    expect(hasDraft()).toBe(true);
    const reopened = render(inlineGrade(initial));
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(
      "12",
    );
    fireEvent.submit(inlineForm());
    await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
    expect(state.save.mock.calls[1][0]).toEqual(request);
    await waitFor(() => expect(hasDraft()).toBe(false));
    reopened.rerender(inlineGrade({ ...initial, points: 12, version: 3 }));
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(
      "12",
    );
  },
);

test("restored edits keep their original column configuration", () => {
  const view = render(inlineGrade());
  fireEvent.change(screen.getByRole("spinbutton"), {
    target: { value: "12.5" },
  });
  view.unmount();
  render(
    inlineGrade(emptyScore, {
      ...manualColumn,
      version: 1,
      maxPoints: 10,
      decimalPlaces: 0,
    }),
  );
  const input = screen.getByRole("spinbutton") as HTMLInputElement;
  expect(input.value).toBe("12.5");
  expect(input.max).toBe("20");
  expect(screen.getByText(messages.gradebook.manual.changed)).toBeTruthy();
  fireEvent.submit(inlineForm());
  expect(state.save).not.toHaveBeenCalled();
});

test("manual drafts are isolated by staff account, column and student", () => {
  const initial = { ...emptyScore, points: 10 };
  const view = render(inlineGrade(initial));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  view.unmount();
  auth.userId = "teacher-b";
  const other = render(inlineGrade(initial));
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("10");
  other.unmount();
  auth.userId = "teacher-a";
  const column = render(
    inlineGrade(initial, {
      ...manualColumn,
      id: "another-column" as Id<"courseGradebookColumns">,
    }),
  );
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("10");
  column.unmount();
  const student = render(
    wrap(
      <CourseGradebookGradeEditor
        column={manualColumn}
        score={initial}
        studentId={"another-student" as Id<"users">}
        studentName="Other"
      />,
    ),
  );
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("10");
  student.unmount();
  render(inlineGrade(initial));
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("12");
});

test("a late save cannot erase a newer edit made after reopening", async () => {
  let finish!: (version: number) => void;
  state.save.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
  );
  const initial = { ...emptyScore, points: 10, version: 2 };
  const view = render(inlineGrade(initial));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  fireEvent.blur(screen.getByRole("spinbutton"));
  view.unmount();
  const reopened = render(inlineGrade(initial));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "15" } });
  await act(async () => {
    finish(3);
  });
  reopened.unmount();
  render(inlineGrade({ ...initial, points: 12, version: 3 }));
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("15");
  expect(screen.getByText(messages.gradebook.manual.changed)).toBeTruthy();
});

test("a restored edit already acknowledged by the server is cleared without another save", async () => {
  const initial = { ...emptyScore, points: 10, version: 2 };
  const view = render(inlineGrade(initial));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  view.unmount();
  render(inlineGrade({ ...initial, points: 12, version: 3 }));
  await waitFor(() => expect(sessionStorage.length).toBe(0));
  expect(screen.queryByText(messages.gradebook.manual.changed)).toBeNull();
  fireEvent.blur(screen.getByRole("spinbutton"));
  expect(state.save).not.toHaveBeenCalled();
});

test("invalid persisted draft data is ignored safely", () => {
  sessionStorage.setItem(
    `flexidual:gradebook-grade:teacher-a:${columnId}:${studentId}`,
    JSON.stringify({ points: "12", score: null }),
  );
  render(inlineGrade({ ...emptyScore, points: 10 }));
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("10");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("publication draft checks ignore other staff, columns and removed students", () => {
  const view = render(inlineGrade({ ...emptyScore, points: 10 }));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  view.unmount();
  expect(
    hasGradebookGradeDraft(
      "teacher-a",
      new Set([columnId]),
      new Set([studentId]),
    ),
  ).toBe(true);
  expect(
    hasGradebookGradeDraft(
      "teacher-b",
      new Set([columnId]),
      new Set([studentId]),
    ),
  ).toBe(false);
  expect(
    hasGradebookGradeDraft(
      "teacher-a",
      new Set(["other"]),
      new Set([studentId]),
    ),
  ).toBe(false);
  expect(
    hasGradebookGradeDraft(
      "teacher-a",
      new Set([columnId]),
      new Set(["other"]),
    ),
  ).toBe(false);
});

test("returning to the old value after a concurrent save still requires reviewing the current grade", () => {
  const initial = { ...emptyScore, points: 10, version: 2 };
  const view = render(inlineGrade(initial));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  view.rerender(inlineGrade({ ...initial, points: 14, version: 3 }));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "10" } });
  expect(screen.getByText(messages.gradebook.manual.changed)).toBeTruthy();
  fireEvent.submit(inlineForm());
  expect(state.save).not.toHaveBeenCalled();
  view.unmount();
  render(inlineGrade({ ...initial, points: 14, version: 3 }));
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("10");
  expect(screen.getByText(messages.gradebook.manual.changed)).toBeTruthy();
});
