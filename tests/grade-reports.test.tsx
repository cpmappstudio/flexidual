import {
  useEffect,
  useImperativeHandle,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GradeReportDialog } from "@/components/dashboards/student-home/grade-report-dialog";
import {
  GradeReports,
  needsReport,
  type GradeReport,
} from "@/components/dashboards/student-home/grade-reports";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";

const now = Date.UTC(2026, 11, 24, 18);
const state = vi.hoisted(() => ({
  queries: [] as { name: string; args: unknown }[],
  results: {} as Record<string, unknown>,
  generate: vi.fn(),
  pdf: vi.fn(),
  print: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useMutation: () => state.generate,
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(query);
    if (args === "skip") return undefined;
    state.queries.push({ name, args });
    return state.results[name];
  },
}));
vi.mock("next/dynamic", () => ({
  default:
    () =>
    ({
      name,
      viewerRef,
      onReady,
    }: {
      name: string;
      viewerRef: Ref<{ print: () => Promise<void> }>;
      onReady: () => void;
    }) => {
      useImperativeHandle(viewerRef, () => ({ print: state.print }));
      // eslint-disable-next-line react-hooks/exhaustive-deps -- ready once
      useEffect(() => onReady(), []);
      return <p>Sheet: {name}</p>;
    },
}));
vi.mock("@/lib/grade-report-pdf", () => ({
  generateGradeReportPdf: state.pdf,
}));
vi.mock("sonner", () => ({ toast: { error: state.toast } }));

const cut = (number: number, extra: Partial<GradeReport> = {}) =>
  ({
    periodId: "period",
    periodName: "2026-2027",
    groupId: `q${number}`,
    name: `Quarter ${number}`,
    isFinal: number === 4,
    endDate: ["2026-10-16", "2026-12-17", "2027-03-12", "2027-05-28"][
      number - 1
    ],
    timeZone: "UTC",
    report: null,
    grades: null,
    ...extra,
  }) as GradeReport;
const grades = (extra = {}) => ({
  published: 6,
  missing: [],
  changed: [],
  ...extra,
});
const saved = {
  id: "report" as Id<"studentGradeReports">,
  generatedAt: Date.UTC(2026, 9, 20, 18),
};
const content = (studentName = "Sofia Reyes") => ({
  studentName,
  cuts: [1, 2, 3, 4].map((number) => ({ name: `Quarter ${number}` })),
  cutIndex: 0,
});
const wrap = (children: ReactNode) => (
  <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
    {children}
  </NextIntlClientProvider>
);
const showList = (reports: GradeReport[], staff: boolean) => {
  const onOpen = vi.fn();
  render(
    wrap(
      <GradeReports
        reports={reports}
        now={now}
        staff={staff}
        onOpen={onOpen}
      />,
    ),
  );
  return onOpen;
};
const rows = () =>
  screen.getAllByRole("listitem").map((row) => {
    const title = within(row).getByRole("heading").textContent;
    const detail = row.querySelector("p")?.textContent;
    const actions = within(row)
      .queryAllByRole("button")
      .map((button) => button.textContent);
    return [title, detail, ...actions];
  });

beforeEach(() => {
  state.queries = [];
  state.results = {};
  state.generate.mockResolvedValue(null);
  state.print.mockResolvedValue(undefined);
  state.pdf.mockImplementation(async () => new Blob(["pdf"]));
  let sheets = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => `blob:${++sheets}`),
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const mock of [state.generate, state.pdf, state.print, state.toast])
    mock.mockReset();
});

test("administration sees what each quarter needs", () => {
  const onOpen = showList(
    [
      cut(1, { report: saved, grades: grades({ changed: ["Art 7"] }) }),
      cut(2, { grades: grades() }),
      cut(3, { grades: grades() }),
      cut(4, { grades: grades() }),
    ],
    true,
  );
  expect(rows()).toEqual([
    [
      "Quarter 1",
      "The Art 7 grade was published after the report",
      "Update report",
      "View current report",
    ],
    [
      "Quarter 2",
      "The grades of all 6 courses are published",
      "Generate report",
    ],
    ["Quarter 3", "After March 12"],
    ["Quarter 4 and final", "After May 28"],
  ]);
  fireEvent.click(
    screen.getByRole("button", { name: "Generate Quarter 2 report" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "View current Quarter 1 report" }),
  );
  expect(onOpen.mock.calls).toEqual([
    [{ periodId: "period", groupId: "q2", review: true }],
    [{ periodId: "period", groupId: "q1", review: false }],
  ]);
});

test("a report waits for the grades of every course, also to be updated", () => {
  const missing = [{ name: "Math", teacherName: "Ana Mejía" }];
  const waiting = [
    cut(1, { grades: grades({ missing }) }),
    cut(2, { report: saved, grades: grades({ missing, changed: ["Art"] }) }),
  ];
  showList(waiting, true);
  expect(rows()).toEqual([
    ["Quarter 1", "The Math grade is missing, by Ana Mejía"],
    ["Quarter 2", "The Math grade is missing, by Ana Mejía", "View report"],
  ]);
  expect(waiting.some((cut) => needsReport(cut, now))).toBe(false);
});

test("a finished quarter without grades has nothing to generate", () => {
  const empty = cut(1, {
    grades: grades({
      published: 0,
      missing: [{ name: "Math", teacherName: "Ana" }],
    }),
  });
  showList([empty, cut(2, { report: saved, grades: grades() })], true);
  expect(rows()).toEqual([
    ["Quarter 1", "No published grades"],
    ["Quarter 2", "Generated on October 20", "View report"],
  ]);
  expect(needsReport(empty, now)).toBe(false);
});

test("the quarter's last day still belongs to the quarter", () => {
  const ready = cut(2, { grades: grades() });
  expect(needsReport(ready, Date.UTC(2026, 11, 17, 23))).toBe(false);
  expect(needsReport(ready, Date.UTC(2026, 11, 18, 1))).toBe(true);
});

test("the student only opens what the school generated", () => {
  showList([cut(1, { report: saved }), cut(2), cut(3)], false);
  expect(rows()).toEqual([
    ["Quarter 1", undefined, "View report"],
    ["Quarter 2", "When the school generates it"],
    ["Quarter 3", "After March 12"],
  ]);
});

const target = { studentId: "learner" as Id<"users">, orgSlug: "campus" };
/** Like the page: the saved report arrives by itself after generating. */
function Administration({ initial }: { initial: GradeReport }) {
  const [current, setCurrent] = useState(initial);
  state.generate.mockImplementation(async () => {
    setCurrent({ ...current, report: saved });
  });
  return (
    <GradeReportDialog
      cut={current}
      review
      target={target}
      studentName="Sofia"
      onClose={vi.fn()}
    />
  );
}

test("administration reviews the sheet, generates it and can download it", async () => {
  state.results = {
    "gradeReports:preview": { content: content(), logoUrl: null },
    "gradeReports:get": { content: content(), generatedAt: 1, logoUrl: null },
  };
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this.download);
  });
  render(
    wrap(
      <Administration
        initial={cut(1, {
          grades: grades(),
        })}
      />,
    ),
  );
  const button = screen.getByRole("button", { name: "Generate report" });
  expect(button).toHaveProperty("disabled", true);
  expect(
    screen.getByText("Once generated, Sofia can see it from their home page."),
  ).toBeDefined();
  expect(screen.queryByRole("button", { name: "Download PDF" })).toBeNull();
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  expect(state.generate).not.toHaveBeenCalled();

  fireEvent.click(button);
  await screen.findByText("Report generated. Sofia can see it now.");
  expect(document.activeElement?.textContent).toBe("Quarter 1 report");
  const download = screen.getByRole("button", { name: "Download PDF" });
  await waitFor(() => expect(download).toHaveProperty("disabled", false));
  fireEvent.click(download);
  expect(clicked).toEqual(["Grade report Quarter 1 - Sofia Reyes.pdf"]);
  expect(state.queries.at(-1)).toEqual({
    name: "gradeReports:get",
    args: { ...target, reportId: "report" },
  });
});

test("a failed save keeps the review open to try again", async () => {
  state.results["gradeReports:preview"] = { content: content(), logoUrl: null };
  state.generate.mockRejectedValue(new Error("offline"));
  render(
    wrap(
      <GradeReportDialog
        cut={cut(1, { report: saved, grades: grades({ changed: ["Art"] }) })}
        review
        target={target}
        studentName="Sofia"
        onClose={vi.fn()}
      />,
    ),
  );
  const button = screen.getByRole("button", { name: "Update report" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
  await waitFor(() => expect(state.toast).toHaveBeenCalledOnce());
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  expect(screen.queryByRole("button", { name: "Print" })).toBeNull();
});

const showSaved = () =>
  render(
    wrap(
      <GradeReportDialog
        cut={cut(1, { report: saved })}
        review={false}
        studentName="Sofia Reyes"
        onClose={vi.fn()}
      />,
    ),
  );

test("the student prints their own report, and a new logo address does not redo it", async () => {
  const report = { content: content(), generatedAt: 1, logoUrl: "logo?1" };
  state.results["gradeReports:get"] = report;
  const view = showSaved();
  const print = screen.getByRole("button", { name: "Print" });
  await waitFor(() => expect(print).toHaveProperty("disabled", false));
  expect(state.queries[0].args).toEqual({ reportId: "report" });
  state.results["gradeReports:get"] = { ...report, logoUrl: "logo?2" };
  view.rerender(
    wrap(
      <GradeReportDialog
        cut={cut(1, { report: saved })}
        review={false}
        studentName="Sofia Reyes"
        onClose={vi.fn()}
      />,
    ),
  );
  expect(state.pdf).toHaveBeenCalledOnce();

  fireEvent.click(print);
  await waitFor(() => expect(state.print).toHaveBeenCalledOnce());
  expect(state.toast).not.toHaveBeenCalled();
  state.print.mockRejectedValue(new Error("blocked"));
  fireEvent.click(print);
  await waitFor(() => expect(state.toast).toHaveBeenCalledOnce());
});

test("a sheet that fails can be tried again, and a lost report says so", async () => {
  state.results["gradeReports:get"] = {
    content: content(),
    generatedAt: 1,
    logoUrl: null,
  };
  state.pdf.mockRejectedValueOnce(new Error("offline"));
  const view = showSaved();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "The report could not be opened.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText(/^Sheet: Grade report Quarter 1/);
  view.unmount();

  state.results["gradeReports:get"] = null;
  showSaved();
  expect(screen.getByRole("alert")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
