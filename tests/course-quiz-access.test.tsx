import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import es from "@/messages/es.json";
import { ConvexError } from "convex/values";

const state = vi.hoisted(() => ({
  grant: vi.fn(),
  loadMore: vi.fn(),
  rows: [] as {
    studentId: string;
    studentName: string;
  }[],
  pages: {} as Record<string, { studentId: string; studentName: string }[]>,
  status: "Exhausted",
  query: vi.fn(),
  canGrant: true,
}));
vi.mock("convex/react", () => ({
  useMutation: () => state.grant,
  useQuery: () => ({ canGrant: state.canGrant }),
  usePaginatedQuery: (_fn: unknown, args: { search: string }) => {
    state.query(args);
    return {
      results: state.pages[args.search] ?? state.rows,
      status: state.status,
      loadMore: state.loadMore,
    };
  },
}));
vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: (value: string) => value,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import {
  CourseQuizAccessButton,
  CourseQuizAccessDialog,
} from "@/components/teaching/classes/course-quiz-access-dialog";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  state.grant.mockReset().mockResolvedValue(null);
  state.canGrant = true;
  state.rows = [{ studentId: "student", studentName: "Lau" }];
  state.pages = {};
  state.status = "Exhausted";
  state.loadMore.mockClear();
  state.query.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function app() {
  return (
    <NextIntlClientProvider locale="es" messages={es} timeZone="America/Bogota">
      <CourseQuizAccessButton
        taskId={"quiz" as Id<"courseTasks">}
        timeZone="America/Bogota"
      />
    </NextIntlClientProvider>
  );
}
function open() {
  const view = render(app());
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.access.action }),
  );
  return view;
}

test("the dialog selects eligible students and converts course-local dates", async () => {
  open();
  expect(
    screen.getByRole("radio", { name: "Ahora" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.queryByLabelText(/Disponible desde/)).toBeNull();
  expect(screen.queryByText(/America\/Bogota/)).toBeNull();
  expect(screen.queryByText(/hasta 50/)).toBeNull();
  const submit = screen.getByRole("button", {
    name: es.courseQuizzes.access.confirm,
  });
  expect(submit.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.change(
    screen.getByLabelText(new RegExp(es.courseQuizzes.access.to)),
    {
      target: { value: "2030-12-12T10:00" },
    },
  );
  fireEvent.click(screen.getByRole("radio", { name: "Programar" }));
  expect(submit.hasAttribute("disabled")).toBe(true);
  fireEvent.change(
    screen.getByLabelText(new RegExp(es.courseQuizzes.access.from)),
    {
      target: { value: "2030-12-12T08:00" },
    },
  );
  fireEvent.click(submit);
  await waitFor(() => expect(state.grant).toHaveBeenCalledOnce());
  expect(state.grant.mock.calls[0][0]).toMatchObject({
    studentIds: ["student"],
    availableAt: Date.UTC(2030, 11, 12, 13),
    dueAt: Date.UTC(2030, 11, 12, 15),
  });
});

test("individual review grants access only to the selected student", async () => {
  render(
    <NextIntlClientProvider locale="es" messages={es} timeZone="America/Bogota">
      <CourseQuizAccessDialog
        taskId={"quiz" as Id<"courseTasks">}
        timeZone="America/Bogota"
        student={{ id: "ana" as Id<"users">, name: "Ana Torres" }}
        onClose={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
  expect(state.query).toHaveBeenCalledWith("skip");
  expect(screen.getByText("Ana Torres")).toBeDefined();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.change(
    screen.getByLabelText(new RegExp(es.courseQuizzes.access.to)),
    { target: { value: "2030-12-12T10:00" } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.access.confirm }),
  );
  await waitFor(() => expect(state.grant).toHaveBeenCalledOnce());
  expect(state.grant.mock.calls[0][0].studentIds).toEqual(["ana"]);
});

test("a failed grant retains the selection and retries with the same operation ID", async () => {
  state.grant.mockRejectedValueOnce(new Error("offline"));
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.change(
    screen.getByLabelText(new RegExp(es.courseQuizzes.access.to)),
    {
      target: { value: "2030-12-12T10:00" },
    },
  );
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.access.confirm }),
  );
  await screen.findByRole("alert");
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.access.confirm }),
  );
  await waitFor(() => expect(state.grant).toHaveBeenCalledTimes(2));
  expect(state.grant.mock.calls[1][0].operationId).toBe(
    state.grant.mock.calls[0][0].operationId,
  );
});

test("no action is offered when the course is not eligible", () => {
  state.canGrant = false;
  render(
    <NextIntlClientProvider locale="es" messages={es}>
      <CourseQuizAccessButton
        taskId={"quiz" as Id<"courseTasks">}
        timeZone="America/Bogota"
      />
    </NextIntlClientProvider>,
  );
  expect(screen.queryByRole("button")).toBeNull();
});

test("searches the server and keeps selections that are absent from search results", async () => {
  state.pages["Bob"] = [{ studentId: "bob", studentName: "Bob" }];
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Buscar estudiante" }),
    { target: { value: "Bob" } },
  );
  expect(state.query).toHaveBeenLastCalledWith({
    taskId: "quiz",
    search: "Bob",
  });
  expect(screen.queryByRole("checkbox", { name: "Lau" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Bob" }));
  expect(screen.getByText("2 estudiantes seleccionados")).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Disponible hasta/), {
    target: { value: "2030-12-12T10:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar acceso" }));
  await waitFor(() => expect(state.grant).toHaveBeenCalledOnce());
  expect(state.grant.mock.calls[0][0]).toMatchObject({
    studentIds: ["bob", "student"],
    availableAt: undefined,
  });
});

test("continues scanning empty pages before reporting that no students match", () => {
  state.rows = [];
  state.status = "CanLoadMore";
  const view = open();
  expect(state.loadMore).toHaveBeenCalledWith(20);
  expect(screen.queryByText(es.courseQuizzes.access.empty)).toBeNull();
  state.status = "Exhausted";
  view.rerender(app());
  expect(screen.getByText(es.courseQuizzes.access.empty)).toBeTruthy();
  state.pages["missing"] = [];
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "missing" },
  });
  expect(screen.getByText(es.courseQuizzes.access.noResults)).toBeTruthy();
});

test("returning to Now ignores a previously entered scheduled start", async () => {
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.click(screen.getByRole("radio", { name: "Programar" }));
  fireEvent.change(screen.getByLabelText(/Disponible desde/), {
    target: { value: "2030-12-12T08:00" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "Ahora" }));
  fireEvent.change(screen.getByLabelText(/Disponible hasta/), {
    target: { value: "2030-12-12T10:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar acceso" }));
  await waitFor(() => expect(state.grant).toHaveBeenCalledOnce());
  expect(state.grant.mock.calls[0][0].availableAt).toBeUndefined();
});

test("only explains the selection limit when reached and allows deselection", () => {
  state.rows = Array.from({ length: 51 }, (_, i) => ({
    studentId: `student${i}`,
    studentName: `Student ${i}`,
  }));
  open();
  expect(screen.queryByText(/hasta 50/)).toBeNull();
  for (let i = 0; i < 50; i++)
    fireEvent.click(screen.getByRole("checkbox", { name: `Student ${i}` }));
  expect(
    screen.getByText(es.courseQuizzes.access.limit.replace("{max}", "50")),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "Student 50" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Student 0" }));
  expect(screen.queryByText(/hasta 50/)).toBeNull();
  expect(
    screen
      .getByRole("checkbox", { name: "Student 50" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("rejects a scheduled closing that precedes its start without submitting", async () => {
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.click(screen.getByRole("radio", { name: "Programar" }));
  fireEvent.change(screen.getByLabelText(/Disponible desde/), {
    target: { value: "2030-12-12T11:00" },
  });
  fireEvent.change(screen.getByLabelText(/Disponible hasta/), {
    target: { value: "2030-12-12T10:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar acceso" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(state.grant).not.toHaveBeenCalled();
});

test("Enter in search never confirms access, while the confirmation button still submits", async () => {
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.change(screen.getByLabelText(/Disponible hasta/), {
    target: { value: "2030-12-12T10:00" },
  });
  expect(
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" }),
  ).toBe(false);
  expect(state.grant).not.toHaveBeenCalled();
  const confirm = screen.getByRole("button", { name: "Confirmar acceso" });
  expect(fireEvent.keyDown(confirm, { key: "Enter" })).toBe(true);
  fireEvent.submit(confirm.closest("form")!);
  await waitFor(() => expect(state.grant).toHaveBeenCalledOnce());
});

test("a server date error explains the dates and preserves the selection", async () => {
  state.grant.mockRejectedValueOnce(
    new ConvexError("INVALID_QUIZ_ACCESS_DATES"),
  );
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.change(screen.getByLabelText(/Disponible hasta/), {
    target: { value: "2030-12-12T10:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar acceso" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    es.courseQuizzes.invalidDates,
  );
  expect(
    screen.getByRole("checkbox", { name: "Lau" }).getAttribute("aria-checked"),
  ).toBe("true");
});

test("a concurrent grant removes only stale selections and preserves dates for a fresh confirmation", async () => {
  state.rows = [
    { studentId: "student", studentName: "Lau" },
    { studentId: "bob", studentName: "Bob" },
  ];
  state.grant.mockRejectedValueOnce(
    new ConvexError({
      code: "QUIZ_ACCESS_NOT_ELIGIBLE",
      invalidStudentIds: ["student"],
    }),
  );
  const view = open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lau" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Bob" }));
  fireEvent.click(screen.getByRole("radio", { name: "Programar" }));
  fireEvent.change(screen.getByLabelText(/Disponible desde/), {
    target: { value: "2030-12-12T08:00" },
  });
  fireEvent.change(screen.getByLabelText(/Disponible hasta/), {
    target: { value: "2030-12-12T10:00" },
  });
  state.rows = [{ studentId: "bob", studentName: "Bob" }];
  view.rerender(app());
  fireEvent.click(screen.getByRole("button", { name: "Confirmar acceso" }));
  await screen.findByRole("alert");
  expect(screen.getByText("1 estudiante seleccionado")).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Lau" })).toBeNull();
  expect(
    screen.getByRole("checkbox", { name: "Bob" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    (screen.getByLabelText(/Disponible desde/) as HTMLInputElement).value,
  ).toBe("2030-12-12T08:00");
  expect(
    (screen.getByLabelText(/Disponible hasta/) as HTMLInputElement).value,
  ).toBe("2030-12-12T10:00");
  fireEvent.click(screen.getByRole("button", { name: "Confirmar acceso" }));
  await waitFor(() => expect(state.grant).toHaveBeenCalledTimes(2));
  expect(state.grant.mock.calls[1][0]).toMatchObject({
    studentIds: ["bob"],
    availableAt: Date.UTC(2030, 11, 12, 13),
    dueAt: Date.UTC(2030, 11, 12, 15),
  });
  expect(state.grant.mock.calls[1][0].operationId).not.toBe(
    state.grant.mock.calls[0][0].operationId,
  );
});
