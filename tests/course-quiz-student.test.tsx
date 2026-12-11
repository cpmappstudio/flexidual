import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import type { Doc } from "@/convex/_generated/dataModel";
import type { api } from "@/convex/_generated/api";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import es from "@/messages/es.json";
import en from "@/messages/en.json";
import pt from "@/messages/pt-BR.json";

type Data = FunctionReturnType<typeof api.courseQuizzes.get>;
const NOW = Date.UTC(2026, 10, 19, 12);
const MINUTE = 60_000;
const state = vi.hoisted(() => ({
  data: undefined as Data | undefined,
  userId: "student",
  connected: true,
  connectionCount: 1,
  serverNow: 0,
  imageRequest: vi.fn(),
  start: vi.fn(),
  save: vi.fn(),
  submit: vi.fn(),
  query: vi.fn(),
  queryArgs: [] as unknown[],
  questionsReady: true,
  desktop: false,
  layoutListeners: new Set<() => void>(),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: state.userId }) }));
vi.mock("@/hooks/use-authenticated-file-request", () => ({
  useAuthenticatedFileRequest: () => state.imageRequest,
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useConvexConnectionState: () => ({
      isWebSocketConnected: state.connected,
      connectionCount: state.connectionCount,
    }),
    useConvex: () => ({ query: state.query }),
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      if (getFunctionName(ref) === "courseQuizzes:getQuestions")
        return state.questionsReady ? state.data?.questions : undefined;
      if (getFunctionName(ref) !== "courseQuizzes:getAttempt")
        throw new Error("Unexpected query");
      state.queryArgs.push(args);
      return state.data;
    },
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
      switch (getFunctionName(ref)) {
        case "courseQuizzes:start":
          return state.start;
        case "courseQuizzes:saveAnswers":
          return state.save;
        case "courseQuizzes:submit":
          return state.submit;
        default:
          throw new Error("Unexpected mutation");
      }
    },
  };
});
vi.mock("@/components/teaching/classes/course-task-grade", () => ({
  CourseTaskGrade: () => <p>publishedGrade</p>,
}));
import { CourseQuizStudent } from "@/components/teaching/classes/course-quiz-student";
import { ClassroomFloatingSuspensionContext } from "@/components/classroom/classroom-floating-suspension";

const task = {
  _id: "quiz-id",
  _creationTime: NOW,
  classId: "class-id",
  createdBy: "teacher-id",
  kind: "quiz",
  title: "Quiz",
  releasedAt: NOW,
  updatedAt: NOW,
  dueAt: NOW + 60 * MINUTE,
  quiz: { durationMinutes: 10 },
  grading: { maxPoints: 10, scaleMax: 100, decimalPlaces: 2 },
  allowLateSubmissions: false,
} as Doc<"courseTasks">;
const questions: Data["questions"] = [
  {
    _id: "choice-question",
    order: 0,
    kind: "single_choice",
    prompt: "Elige un número",
    maxPoints: 2,
    options: [
      { id: "a", label: "Uno" },
      { id: "b", label: "Dos" },
    ],
  },
  {
    _id: "text-question",
    order: 1,
    kind: "text",
    prompt: "Explica tu respuesta",
    maxPoints: 8,
  },
] as Data["questions"];
const timing = () => ({
  startedAt: NOW,
  timeLimitAt: NOW + 10 * MINUTE,
  endsAt: NOW + 10 * MINUTE,
  submittedAt: undefined as number | undefined,
});
const initialData = (): Data => ({
  durationMinutes: 10,
  dueAt: task.dueAt!,
  canManage: false,
  canStart: true,
  canAnswer: false,
  attempt: null,
  questions: [],
  answers: [],
});
function activeData(): Data {
  return {
    ...initialData(),
    canStart: false,
    canAnswer: true,
    attempt: timing(),
    questions,
  };
}
function setup(
  currentTask = task,
  suspendFloating: (() => () => void) | null = null,
) {
  const component = (value = currentTask) => (
    <NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
      <ClassroomFloatingSuspensionContext.Provider value={suspendFloating}>
        <CourseQuizStudent task={value} timeZone="UTC" />
      </ClassroomFloatingSuspensionContext.Provider>
    </NextIntlClientProvider>
  );
  return { ...render(component()), component };
}
function navigateQuestion(number: number) {
  if (
    !screen.queryByRole("navigation", {
      name: es.courseQuizzes.questionNavigator,
    })
  )
    fireEvent.click(
      screen.getByRole("button", {
        name: new RegExp(`^${es.courseQuizzes.questionNavigator}:`),
      }),
    );
  fireEvent.click(
    screen.getByRole("button", { name: new RegExp(`^Pregunta ${number}:`) }),
  );
}
function textAnswer() {
  if (!screen.queryByLabelText("Explica tu respuesta", { exact: false }))
    navigateQuestion(2);
  return screen.getByLabelText<HTMLTextAreaElement>("Explica tu respuesta", {
    exact: false,
  });
}
async function flush() {
  await act(async () => {});
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "performance",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
  vi.setSystemTime(NOW);
  window.sessionStorage.clear();
  state.data = initialData();
  state.userId = "student";
  state.connected = true;
  state.connectionCount = 1;
  state.serverNow = NOW;
  state.queryArgs = [];
  state.questionsReady = true;
  state.desktop = false;
  state.layoutListeners.clear();
  state.start.mockReset().mockImplementation(async () => {
    const existing = state.data?.attempt ?? timing();
    state.data = {
      ...state.data!,
      attempt: existing,
      questions: state.data?.questions.length
        ? state.data.questions
        : questions,
    };
    return { ...existing, serverNow: state.serverNow };
  });
  state.save
    .mockReset()
    .mockImplementation(
      async ({
        answers,
      }: {
        answers: { questionId: string; expectedVersion: number }[];
      }) =>
        answers.map((answer) => ({
          questionId: answer.questionId,
          version: answer.expectedVersion + 1,
        })),
    );
  state.submit.mockReset().mockResolvedValue({ submittedAt: NOW + MINUTE });
  state.query.mockReset().mockImplementation(async () => state.data);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(min-width: 1280px)" && state.desktop,
      addEventListener: (_event: string, listener: () => void) =>
        state.layoutListeners.add(listener),
      removeEventListener: (_event: string, listener: () => void) =>
        state.layoutListeners.delete(listener),
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("does not start or expose questions until the student explicitly begins", async () => {
  setup();
  expect(screen.getByText(es.courseQuizzes.startRules)).toBeTruthy();
  expect(screen.queryByText(es.courseQuizzes.unansweredScoreHint)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.scoringRulesTitle }),
  );
  expect(screen.getByText(es.courseQuizzes.unansweredScoreHint)).toBeTruthy();
  expect(
    screen.getByText(es.courseQuizzes.multipleChoiceScoringHint),
  ).toBeTruthy();
  expect(screen.queryByText("Elige un número")).toBeNull();
  expect(state.start).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.startQuiz }),
  );
  await flush();
  expect(state.start).toHaveBeenCalledOnce();
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.scoringRulesTitle }),
  ).toBeNull();
  expect(screen.getByRole("timer").textContent).toBe("10:00");
  expect(textAnswer()).toBeTruthy();
});

test("teacher instructions are shown only before starting the quiz", async () => {
  const description = "Explica tus procedimientos con tus propias palabras.";
  setup({ ...task, description });
  expect(screen.getByText(description)).toBeTruthy();
  expect(
    screen.getByText(description).compareDocumentPosition(
      screen.getByRole("heading", {
        name: es.courseTasks.datesAndAvailability,
      }),
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.startQuiz }),
  );
  await flush();
  expect(screen.queryByText(description)).toBeNull();
  expect(
    screen.queryByRole("button", { name: es.courseTasks.instructions }),
  ).toBeNull();
});

test("suspends the floating classroom from starting until submission without affecting answers", async () => {
  const resume = vi.fn();
  const suspend = vi.fn(() => resume);
  setup(task, suspend);
  expect(suspend).not.toHaveBeenCalled();

  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.startQuiz }),
  );
  expect(suspend).toHaveBeenCalledTimes(1);
  await flush();
  fireEvent.click(screen.getByRole("radio", { name: "Dos" }));
  fireEvent.change(textAnswer(), { target: { value: "Dos unidades" } });
  expect(suspend).toHaveBeenCalledTimes(1);
  expect(resume).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.confirmSubmit }),
  );
  await flush();

  expect(state.submit).toHaveBeenCalledTimes(1);
  expect(screen.getByText(es.courseQuizzes.attemptSubmitted)).toBeTruthy();
  expect(resume).toHaveBeenCalledTimes(1);
});

test("keeps a resumed quiz's floating classroom suspended while questions load and releases it on exit", async () => {
  state.data = activeData();
  state.questionsReady = false;
  const resume = vi.fn();
  const suspend = vi.fn(() => resume);
  const view = setup(task, suspend);
  expect(suspend).toHaveBeenCalledTimes(1);
  await flush();
  state.questionsReady = true;
  view.rerender(view.component());
  await flush();
  expect(screen.getByRole("radio", { name: "Dos" })).toBeTruthy();
  expect(suspend).toHaveBeenCalledTimes(1);
  expect(resume).not.toHaveBeenCalled();

  view.unmount();
  expect(resume).toHaveBeenCalledTimes(1);
});

test("restores floating classroom availability if starting the quiz fails", async () => {
  state.start.mockRejectedValueOnce(new Error("START_FAILED"));
  const resume = vi.fn();
  const suspend = vi.fn(() => resume);
  setup(task, suspend);
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.startQuiz }),
  );
  expect(suspend).toHaveBeenCalledTimes(1);
  await flush();
  expect(resume).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.startQuiz }),
  ).toBeTruthy();
});

test("header groups progress with saving and the navigator distinguishes the current, answered and unanswered questions", async () => {
  state.data = {
    ...activeData(),
    answers: [
      {
        questionId: questions[0]._id,
        answer: { kind: "single_choice", optionId: "b" },
        version: 1,
      },
    ],
  };
  setup();
  await flush();
  const progress = screen
    .getByText("1 de 2 respondidas")
    .closest('[role="status"]');
  expect(progress?.textContent).toContain(es.courseQuizzes.answersSaved);
  navigateQuestion(2);
  await flush();
  const trigger = screen.getByRole("button", {
    name: `${es.courseQuizzes.questionNavigator}: Pregunta 2 de 2`,
  });
  expect(trigger.className).not.toContain("fixed");
  expect(trigger.textContent).toBe(es.courseQuizzes.questionNavigator);
  const position = screen.getByText("Pregunta 2 de 2");
  expect(screen.getAllByText("Pregunta 2 de 2")).toHaveLength(1);
  expect(position.closest("legend")?.textContent).toContain("Peso: 8");
  fireEvent.click(trigger);
  expect(
    screen.getByRole("dialog", { name: es.courseQuizzes.questionNavigator }),
  ).toBeTruthy();
  const answered = screen.getByRole("button", {
    name: "Pregunta 1: Respondida",
  });
  const current = screen.getByRole("button", {
    name: "Pregunta 2: Sin respuesta",
  });
  expect(answered.getAttribute("data-variant")).toBe("outline");
  expect(answered.querySelector("svg")).toBeTruthy();
  expect(current.getAttribute("data-variant")).toBe("default");
  expect(current.getAttribute("aria-current")).toBe("step");
  expect(current.textContent).toBe("2");
  fireEvent.keyDown(document, { key: "Escape" });
  await tick(0);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", {
      name: `${es.courseQuizzes.questionNavigator}: Pregunta 2 de 2`,
    }),
  );
});

test("resumes a saved attempt with the server clock and saved answers", async () => {
  state.data = {
    ...activeData(),
    answers: [
      {
        questionId: questions[1]._id,
        version: 2,
        answer: { kind: "text", text: "Trabajo guardado" },
      },
    ],
  };
  state.serverNow = NOW + 4 * MINUTE;
  setup();
  await flush();
  expect(screen.getByRole("timer").textContent).toBe("06:00");
  expect((textAnswer() as HTMLTextAreaElement).value).toBe("Trabajo guardado");
  expect(state.start).toHaveBeenCalledOnce();
});

test("multiple selections count as one answer, autosave together, and can be cleared", async () => {
  const multiple = {
    _id: "multiple-question",
    order: 0,
    kind: "multiple_choice",
    prompt: "Animales domésticos",
    maxPoints: 2,
    options: [
      { id: "cat", label: "Gato" },
      { id: "lion", label: "León" },
      { id: "dog", label: "Perro" },
    ],
  } as Data["questions"][number];
  state.data = { ...activeData(), questions: [multiple] };
  setup();
  await flush();
  expect(
    screen.getByText(es.courseQuizzes.multipleChoiceAnswerHint),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Perro" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Gato" }));
  expect(screen.getByText("1 de 1 respondidas")).toBeTruthy();
  await tick(500);
  expect(state.save.mock.calls[0][0].answers).toEqual([
    {
      questionId: multiple._id,
      expectedVersion: 0,
      answer: { kind: "multiple_choice", optionIds: ["dog", "cat"] },
    },
  ]);
  fireEvent.click(screen.getByRole("checkbox", { name: "Perro" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Gato" }));
  expect(screen.getByText("0 de 1 respondidas")).toBeTruthy();
  expect(
    screen
      .getAllByRole("checkbox")
      .every((box) => box.getAttribute("aria-checked") === "false"),
  ).toBe(true);
  await tick(500);
  expect(state.save.mock.calls[1][0].answers[0]).toMatchObject({
    expectedVersion: 1,
    answer: { kind: "multiple_choice", optionIds: [] },
  });
});

test("waits for the separate questions query before exposing answer controls", async () => {
  state.data = activeData();
  state.questionsReady = false;
  const s = setup();
  await flush();
  expect(
    screen.queryByLabelText("Explica tu respuesta", { exact: false }),
  ).toBeNull();
  state.questionsReady = true;
  s.rerender(s.component());
  await flush();
  expect(textAnswer()).toBeTruthy();
  expect(state.start).toHaveBeenCalledTimes(1);
});

test("separate query refreshes preserve pending answers and the focused input", async () => {
  state.data = activeData();
  const s = setup();
  await flush();
  const input = textAnswer() as HTMLTextAreaElement;
  input.focus();
  fireEvent.change(input, { target: { value: "Borrador local" } });
  state.questionsReady = false;
  s.rerender(s.component());
  expect(textAnswer()).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Borrador local");
  await tick(500);
  expect(state.save).toHaveBeenCalledOnce();
});

test("a bad device clock cannot change the attempt countdown or cause per-second backend reads", async () => {
  state.data = activeData();
  setup();
  await flush();
  vi.setSystemTime(NOW + 24 * 60 * MINUTE);
  await tick(2_000);
  expect(screen.getByRole("timer").textContent).toBe("09:58");
  expect(screen.getByRole("timer").getAttribute("aria-live")).toBe("off");
  expect(
    state.queryArgs.every(
      (args) =>
        JSON.stringify(args) ===
        JSON.stringify({ taskId: task._id, now: task.updatedAt }),
    ),
  ).toBe(true);
  expect(state.start).toHaveBeenCalledOnce();
});

test("losing connectivity keeps local edits but never marks them saved or pauses time", async () => {
  state.data = activeData();
  const s = setup();
  await flush();
  state.connected = false;
  s.rerender(s.component());
  fireEvent.change(textAnswer(), {
    target: { value: "Sin conexión" },
  });
  await tick(3_000);
  expect(screen.getByRole("timer").textContent).toBe("09:57");
  expect(screen.getByText(es.courseQuizzes.offlineHint)).toBeTruthy();
  expect(screen.getByText(es.courseQuizzes.unsavedAnswers)).toBeTruthy();
  expect(state.save).not.toHaveBeenCalled();
  state.connected = true;
  state.connectionCount++;
  state.serverNow = NOW + 3_000;
  s.rerender(s.component());
  await flush();
  await tick(500);
  expect(state.save).toHaveBeenCalledOnce();
  expect(screen.getByText(es.courseQuizzes.answersSaved)).toBeTruthy();
});

test("the browser offline event blocks writes before the WebSocket notices the disconnection", async () => {
  state.data = activeData();
  setup();
  await flush();
  const online = vi
    .spyOn(window.navigator, "onLine", "get")
    .mockReturnValue(false);
  fireEvent(window, new Event("offline"));
  fireEvent.change(textAnswer(), {
    target: { value: "Pending offline" },
  });
  await tick(1_000);
  expect(screen.getByText(es.courseQuizzes.offlineHint)).toBeTruthy();
  expect(state.save).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  state.serverNow = NOW + 1_000;
  fireEvent(window, new Event("online"));
  await flush();
  await tick(500);
  expect(state.save).toHaveBeenCalledOnce();
  expect(state.start).toHaveBeenCalledTimes(2);
});

test("an offline device waking with an uncertain clock must synchronize before answering again", async () => {
  state.data = activeData();
  const s = setup();
  await flush();
  state.connected = false;
  s.rerender(s.component());
  vi.setSystemTime(NOW + 5 * MINUTE);
  await tick(1_000);
  expect(screen.getByRole("timer").textContent).toBe("—");
  expect(screen.getByText(es.courseQuizzes.clockSyncError)).toBeTruthy();
  expect(textAnswer().closest("fieldset")?.disabled).toBe(true);
  state.connected = true;
  state.serverNow = NOW + 5 * MINUTE;
  s.rerender(s.component());
  await flush();
  expect(screen.getByRole("timer").textContent).toBe("05:00");
  expect(textAnswer().closest("fieldset")?.disabled).toBe(false);
});

test("changes to closing time affect the current display without resetting the personal limit", async () => {
  state.data = activeData();
  const s = setup();
  await flush();
  state.data = { ...state.data, dueAt: NOW + 2 * MINUTE };
  s.rerender(s.component({ ...task, dueAt: state.data.dueAt }));
  expect(screen.getByRole("timer").textContent).toBe("02:00");
  state.data = { ...state.data, dueAt: NOW + 60 * MINUTE };
  s.rerender(s.component());
  expect(screen.getByRole("timer").textContent).toBe("10:00");
  expect(state.start).toHaveBeenCalledOnce();
});

test("a closing-date subscription refresh preserves the focused answer and applies the latest deadline", async () => {
  state.data = activeData();
  const s = setup();
  await flush();
  const input = textAnswer();
  fireEvent.change(input, { target: { value: "Sigo escribiendo" } });
  input.focus();
  state.data = undefined;
  s.rerender(
    s.component({ ...task, dueAt: NOW + 2 * MINUTE, updatedAt: NOW + 1_000 }),
  );
  expect(textAnswer()).toBe(input);
  expect(document.activeElement).toBe(input);
  expect((input as HTMLTextAreaElement).value).toBe("Sigo escribiendo");
  expect(screen.getByRole("timer").textContent).toBe("02:00");
});

test("expiry disables answers and waits for authoritative automatic submission without sending late drafts", async () => {
  state.data = { ...activeData(), dueAt: NOW + 1_000 };
  const s = setup({ ...task, dueAt: NOW + 1_000 });
  await flush();
  fireEvent.change(textAnswer(), {
    target: { value: "Pendiente" },
  });
  await tick(1_000);
  expect(screen.getByRole("timer").textContent).toBe("00:00");
  expect(screen.getByText(es.courseQuizzes.timeExpiredHint)).toBeTruthy();
  expect(textAnswer().closest("fieldset")?.disabled).toBe(true);
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
  expect(state.submit).not.toHaveBeenCalled();
  state.data = {
    ...state.data,
    attempt: { ...timing(), submittedAt: NOW + 1_000 },
  };
  s.rerender(s.component());
  expect(screen.getByText(es.courseQuizzes.attemptSubmitted)).toBeTruthy();
  expect(screen.getByText("publishedGrade")).toBeTruthy();
});

test("the materialized global close immediately locks inputs even with clock delivery latency", async () => {
  state.data = activeData();
  const s = setup();
  await flush();
  s.rerender(
    s.component({ ...task, quiz: { durationMinutes: 10, closedAt: NOW } }),
  );
  expect(screen.getByRole("timer").textContent).toBe("00:00");
  expect(textAnswer().closest("fieldset")?.disabled).toBe(true);
});

test("manual submission is offered only on the last question after every answer, including unflushed final edits", async () => {
  state.data = activeData();
  setup();
  await flush();
  fireEvent.click(screen.getByRole("radio", { name: "Dos" }));
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
  fireEvent.change(textAnswer(), { target: { value: "Dos unidades" } });
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.previousQuestion }),
  );
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.nextQuestion }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  );
  expect(screen.getByRole("alertdialog").textContent).toContain(
    es.courseQuizzes.confirmSubmitHint,
  );
  expect(state.submit).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.confirmSubmit }),
  );
  await flush();
  expect(state.submit.mock.calls[0][0].answers).toEqual([
    {
      questionId: questions[0]._id,
      answer: { kind: "single_choice", optionId: "b" },
      expectedVersion: 0,
    },
    {
      questionId: questions[1]._id,
      answer: { kind: "text", text: "Dos unidades" },
      expectedVersion: 0,
    },
  ]);
  expect(screen.getByText(es.courseQuizzes.attemptSubmitted)).toBeTruthy();
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByText("Correcta")).toBeNull();
});

test("a failed manual delivery closes the confirmation and keeps the answer available for retry", async () => {
  state.data = activeData();
  state.submit.mockRejectedValueOnce(new Error("Temporary failure"));
  setup();
  await flush();
  fireEvent.click(screen.getByRole("radio", { name: "Dos" }));
  fireEvent.change(textAnswer(), {
    target: { value: "Conservar respuesta" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.confirmSubmit }),
  );
  await flush();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain(
    es.courseQuizzes.answerSaveError,
  );
  expect((textAnswer() as HTMLTextAreaElement).value).toBe(
    "Conservar respuesta",
  );
});

test("a conflict preserves the student's draft until explicitly loading server answers", async () => {
  state.data = activeData();
  state.save.mockRejectedValueOnce(new ConvexError("QUIZ_ANSWER_CHANGED"));
  setup();
  await flush();
  fireEvent.change(textAnswer(), {
    target: { value: "Borrador local" },
  });
  await tick(500);
  expect(screen.getByRole("alert").textContent).toContain(
    es.courseQuizzes.answerConflict,
  );
  state.query.mockResolvedValue({
    ...state.data,
    answers: [
      {
        questionId: questions[1]._id,
        answer: { kind: "text", text: "Desde otra pestaña" },
        version: 2,
      },
    ],
  });
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.loadSavedAnswers }),
  );
  await flush();
  expect((textAnswer() as HTMLTextAreaElement).value).toBe(
    "Desde otra pestaña",
  );
});

test("focus resynchronizes an existing attempt without changing its start or duration", async () => {
  state.data = activeData();
  setup();
  await flush();
  state.serverNow = NOW + 5 * MINUTE;
  fireEvent.focus(window);
  await flush();
  expect(screen.getByRole("timer").textContent).toBe("05:00");
  expect(state.start).toHaveBeenCalledTimes(2);
});

test("responses held during a long disconnection are replaced by a fresh clock sample", async () => {
  state.data = activeData();
  let resolve!: (value: object) => void;
  state.start.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  setup();
  await flush();
  await tick(6_000);
  state.serverNow = NOW + 6_000;
  await act(async () => resolve({ ...timing(), serverNow: NOW }));
  expect(state.start).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("timer").textContent).toBe("09:54");
});

test("a delayed clock sample does not show the response transit time as extra time", async () => {
  state.data = activeData();
  let resolve!: (value: object) => void;
  state.start.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  setup();
  await flush();
  await tick(4_000);
  await act(async () => resolve({ ...timing(), serverNow: NOW }));
  expect(state.start).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("timer").textContent).toBe("09:56");
  await tick(2_000);
  expect(screen.getByRole("timer").textContent).toBe("09:54");
});

test("a closed quiz cannot start and confirmed submissions cannot start a second attempt", async () => {
  const s = setup({ ...task, quiz: { durationMinutes: 10, closedAt: NOW } });
  expect(screen.getByText(es.courseQuizzes.quizClosed)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.startQuiz }),
  ).toBeNull();
  state.data = { ...activeData(), attempt: { ...timing(), submittedAt: NOW } };
  s.rerender(s.component(task));
  await flush();
  expect(screen.getByText(es.courseQuizzes.attemptSubmitted)).toBeTruthy();
  expect(state.start).not.toHaveBeenCalled();
});

test("identity changes cannot carry another student's pending answer or pending autosave", async () => {
  state.data = activeData();
  const s = setup();
  await flush();
  fireEvent.change(textAnswer(), {
    target: { value: "Respuesta privada" },
  });
  state.userId = "other-student";
  s.rerender(s.component());
  await flush();
  expect((textAnswer() as HTMLTextAreaElement).value).toBe("");
  await tick(500);
  expect(state.save).not.toHaveBeenCalled();
});

test.each([
  ["en", en],
  ["pt-BR", pt],
] as const)(
  "student instructions and actions have complete %s translations",
  (locale, messages) => {
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={messages}
        timeZone="UTC"
      >
        <CourseQuizStudent task={task} timeZone="UTC" />
      </NextIntlClientProvider>,
    );
    expect(
      screen.getByRole("button", { name: messages.courseQuizzes.startQuiz }),
    ).toBeTruthy();
    expect(screen.getByText(messages.courseQuizzes.startRules)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: messages.courseQuizzes.scoringRulesTitle,
      }),
    );
    expect(
      screen.getByText(messages.courseQuizzes.unansweredScoreHint),
    ).toBeTruthy();
    expect(
      screen.getByText(messages.courseQuizzes.multipleChoiceScoringHint),
    ).toBeTruthy();
  },
);

test("server question order drives numbering while drafts remain bound to their question IDs", async () => {
  state.data = {
    ...activeData(),
    questions: [...questions].reverse(),
    answers: [
      {
        questionId: questions[1]._id,
        version: 1,
        answer: { kind: "text", text: "Respuesta guardada" },
      },
    ],
  };
  setup();
  await flush();
  const fieldsets = document.querySelectorAll("fieldset");
  expect(fieldsets[0].textContent).toContain("Pregunta 1");
  expect(fieldsets[0].textContent).toContain("Explica tu respuesta");
  expect(fieldsets).toHaveLength(1);
  const text = textAnswer();
  expect(text.value).toBe("Respuesta guardada");
  fireEvent.change(text, { target: { value: "Respuesta editada" } });
  await flush();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(state.save.mock.calls.at(-1)?.[0].answers).toEqual([
    {
      questionId: questions[1]._id,
      expectedVersion: 1,
      answer: { kind: "text", text: "Respuesta editada" },
    },
  ]);
});

test("quiz content is not selectable while written responses remain editable", async () => {
  state.data = activeData();
  setup();
  await flush();
  const fieldset = textAnswer().closest("fieldset")!;
  expect(fieldset.parentElement!.classList.contains("select-none")).toBe(true);
  const input = textAnswer();
  expect(input.classList.contains("select-text")).toBe(true);
});

test("active answering stays focused without a course-exit action while the timer and autosave continue", async () => {
  state.data = activeData();
  setup();
  await flush();
  const region = screen.getByRole("region", {
    name: es.courseQuizzes.studentQuiz,
  });
  expect(region.getAttribute("data-quiz-active")).toBe("true");
  expect(document.activeElement).toBe(region.querySelector("fieldset"));
  expect(
    screen.queryByRole("button", { name: /Volver al curso|Continuar quiz/ }),
  ).toBeNull();
  fireEvent.change(textAnswer(), { target: { value: "Sigue guardándose" } });
  await tick(2_000);
  expect(state.save).toHaveBeenCalledOnce();
  expect(screen.getByRole("timer").textContent).toBe("09:58");
  expect(textAnswer().value).toBe("Sigue guardándose");
  expect(region.getAttribute("data-quiz-active")).toBe("true");
  expect(state.start).toHaveBeenCalledOnce();
});

test("paging preserves unsaved answers by ID, allows skipping, and never restarts or submits", async () => {
  state.data = activeData();
  setup();
  await flush();
  expect(document.querySelectorAll("fieldset")).toHaveLength(1);
  expect(
    screen
      .getByRole("button", { name: es.courseQuizzes.previousQuestion })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.nextQuestion }),
  );
  const position = screen.getByText("Pregunta 2 de 2");
  expect(screen.getAllByText("Pregunta 2 de 2")).toHaveLength(1);
  expect(position.closest("legend")?.textContent).toContain("Peso: 8");
  fireEvent.change(textAnswer(), {
    target: { value: "Sin esperar al autoguardado" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.previousQuestion }),
  );
  fireEvent.click(screen.getByRole("radio", { name: "Uno" }));
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.nextQuestion }),
  );
  expect(textAnswer().value).toBe("Sin esperar al autoguardado");
  expect(screen.getByText("2 de 2 respondidas")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.nextQuestion }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeTruthy();
  await tick(500);
  expect(state.save).toHaveBeenCalledOnce();
  expect(state.save.mock.calls[0][0].answers).toHaveLength(2);
  expect(state.start).toHaveBeenCalledOnce();
  expect(state.submit).not.toHaveBeenCalled();
});

test("restores the current question in the same tab without changing a server shuffled order", async () => {
  state.data = activeData();
  const first = setup();
  await flush();
  navigateQuestion(2);
  first.unmount();
  setup();
  await flush();
  const position = screen.getByText("Pregunta 2 de 2");
  expect(screen.getAllByText("Pregunta 2 de 2")).toHaveLength(1);
  expect(position.closest("legend")?.textContent).toContain("Peso: 8");
  expect(textAnswer().value).toBe("");
  expect(document.activeElement).toBe(document.querySelector("fieldset"));
});

test("invalid or outdated stored question IDs safely fall back to the first question", async () => {
  sessionStorage.setItem(
    `flexidual:quiz-position:v1:student:${task._id}`,
    JSON.stringify("deleted-question"),
  );
  state.data = activeData();
  setup();
  await flush();
  expect(screen.getByText("Pregunta 1 de 2")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Uno" })).toBeTruthy();
});

test("the last question links to pending answers and submission disappears when an answer is cleared", async () => {
  state.data = activeData();
  setup();
  await flush();
  fireEvent.change(textAnswer(), { target: { value: "Respuesta" } });
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Responder pendientes (1)" }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("radio", { name: "Uno" }).closest("fieldset"),
  );
  fireEvent.click(screen.getByRole("radio", { name: "Uno" }));
  navigateQuestion(2);
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeTruthy();
  fireEvent.change(textAnswer(), { target: { value: "   \n " } });
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
  expect(state.submit).not.toHaveBeenCalled();
});

test("50-question navigation is bounded to one rendered answer and reports response status without correctness", async () => {
  state.data = {
    ...activeData(),
    questions: Array.from({ length: 50 }, (_, index) => ({
      ...questions[1],
      _id: `text-${index}`,
      prompt: `Ejercicio ${index + 1}`,
    })) as Data["questions"],
  };
  setup();
  await flush();
  navigateQuestion(50);
  expect(screen.getByText("Pregunta 50 de 50")).toBeTruthy();
  expect(document.querySelectorAll("fieldset")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Ejercicio 50", { exact: false }), {
    target: { value: "Mi respuesta" },
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: new RegExp(`^${es.courseQuizzes.questionNavigator}:`),
    }),
  );
  const last = screen.getByRole("button", { name: "Pregunta 50: Respondida" });
  expect(last.getAttribute("aria-current")).toBe("step");
  expect(screen.getByRole("button", { name: /^Pregunta 1:/ }).textContent).toBe(
    "1",
  );
  expect(screen.queryByText(es.courseQuizzes.correct)).toBeNull();
  fireEvent.click(last);
  await tick(0);
  expect(document.activeElement).toBe(document.querySelector("fieldset"));
});

test("navigation stays disabled while an active attempt is waiting for its question list", async () => {
  state.data = { ...activeData(), questions: [] };
  state.start.mockResolvedValue({ ...timing(), serverNow: NOW });
  setup();
  await flush();
  for (const name of [
    es.courseQuizzes.previousQuestion,
    es.courseQuizzes.nextQuestion,
  ])
    expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(
      true,
    );
  expect(
    screen
      .getByRole("button", {
        name: `${es.courseQuizzes.questionNavigator}: Pregunta 0 de 0`,
      })
      .hasAttribute("disabled"),
  ).toBe(true);
});

test.each([
  ["en", en],
  ["pt-BR", pt],
] as const)(
  "active question navigation and instructions have complete %s translations",
  async (locale, messages) => {
    state.data = activeData();
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={messages}
        timeZone="UTC"
      >
        <CourseQuizStudent task={task} timeZone="UTC" />
      </NextIntlClientProvider>,
    );
    await flush();
    for (const name of [
      messages.courseQuizzes.previousQuestion,
      messages.courseQuizzes.nextQuestion,
      messages.courseQuizzes.questionNavigator,
    ])
      expect(
        screen.getByRole("button", { name: new RegExp(`^${name}`) }),
      ).toBeTruthy();
    expect(
      screen.getByText(messages.courseQuizzes.singleChoiceAnswerHint),
    ).toBeTruthy();
  },
);

test("a single-question quiz only offers submission when its selection is present", async () => {
  state.data = { ...activeData(), questions: [questions[0]] };
  setup();
  await flush();
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
  expect(screen.getByRole("radiogroup").getAttribute("aria-required")).toBe(
    "true",
  );
  expect(document.querySelector("label .text-destructive")?.textContent).toBe(
    "*",
  );
  fireEvent.click(screen.getByRole("radio", { name: "Uno" }));
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Dos" }));
  expect(
    screen.getByRole("radio", { name: "Dos" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen.getByRole("radio", { name: "Uno" }).getAttribute("aria-checked"),
  ).toBe("false");
  expect(screen.queryByRole("button", { name: /Borrar selección/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeTruthy();
});
test("one multiple-choice selection counts as an answer without requiring correctness or leaking the key", async () => {
  state.data = {
    ...activeData(),
    questions: [
      {
        ...questions[0],
        kind: "multiple_choice",
        options:
          questions[0].kind === "single_choice" ? questions[0].options : [],
      },
    ] as Data["questions"],
  };
  setup();
  await flush();
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Uno" }));
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Uno" }));
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.submitQuiz }),
  ).toBeNull();
});

test("a confirmation invalidated by another session stays closed until the student requests submission again", async () => {
  const savedText = {
    questionId: questions[1]._id,
    answer: { kind: "text", text: "Respuesta" } as const,
    version: 1,
  };
  state.data = {
    ...activeData(),
    answers: [
      {
        questionId: questions[0]._id,
        answer: { kind: "single_choice", optionId: "b" },
        version: 1,
      },
      savedText,
    ],
  };
  const s = setup();
  await flush();
  navigateQuestion(2);
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  );
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  state.data = {
    ...state.data!,
    answers: [
      {
        questionId: questions[0]._id,
        answer: { kind: "single_choice", optionId: null },
        version: 2,
      },
      savedText,
    ],
  };
  s.rerender(s.component());
  await flush();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Responder pendientes (1)" }),
  );
  fireEvent.click(screen.getByRole("radio", { name: "Uno" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(state.submit).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.nextQuestion }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.submitQuiz }),
  );
  expect(screen.getByRole("alertdialog")).toBeTruthy();
});

test("the desktop board starts open, remains visible while navigating, and can be hidden without losing answers", async () => {
  state.desktop = true;
  state.data = activeData();
  setup();
  await flush();
  expect(
    screen.getByRole("navigation", {
      name: es.courseQuizzes.questionNavigator,
    }),
  ).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen
      .getByRole("heading", { name: task.title })
      .querySelector("img")
      ?.getAttribute("src"),
  ).toContain("quizzes-icon.svg");
  navigateQuestion(2);
  fireEvent.change(textAnswer(), { target: { value: "Trabajo conservado" } });
  expect(
    screen
      .getByRole("button", { name: "Pregunta 2: Respondida" })
      .getAttribute("aria-current"),
  ).toBe("step");
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.previousQuestion }),
  );
  expect(
    screen
      .getByRole("button", { name: "Pregunta 1: Sin respuesta" })
      .getAttribute("aria-current"),
  ).toBe("step");
  fireEvent.click(
    screen.getByRole("button", {
      name: new RegExp(`^${es.courseQuizzes.questionNavigator}:`),
    }),
  );
  expect(
    screen.queryByRole("navigation", {
      name: es.courseQuizzes.questionNavigator,
    }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.nextQuestion }),
  );
  expect(textAnswer().value).toBe("Trabajo conservado");
  await tick(1000);
  expect(screen.getByRole("timer").textContent).toBe("09:59");
  navigateQuestion(1);
  expect(
    screen.getByRole("navigation", {
      name: es.courseQuizzes.questionNavigator,
    }),
  ).toBeTruthy();
});

test("narrowing the viewport closes the desktop board without remounting the answer and the drawer returns focus on same-question selection", async () => {
  state.desktop = true;
  state.data = activeData();
  setup();
  await flush();
  const input = textAnswer();
  fireEvent.change(input, { target: { value: "Misma respuesta" } });
  input.focus();
  act(() => {
    state.desktop = false;
    for (const listener of state.layoutListeners) listener();
  });
  await flush();
  expect(textAnswer()).toBe(input);
  expect(input.value).toBe("Misma respuesta");
  expect(
    screen.queryByRole("navigation", {
      name: es.courseQuizzes.questionNavigator,
    }),
  ).toBeNull();
  navigateQuestion(2);
  await tick(0);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(input.closest("fieldset"));
});

test("image preloading waits for an explicit start and releases the attempt cache on logout", async () => {
  let sequence = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => `blob:attempt-${++sequence}`),
      revokeObjectURL: vi.fn(),
    }),
  );
  state.imageRequest
    .mockReset()
    .mockImplementation(async () => new Response(new Uint8Array([1, 2, 3])));
  state.data = {
    ...initialData(),
    questions: questions.map((question, index) => ({
      ...question,
      image: {
        id: `image-${index}` as import("@/convex/_generated/dataModel").Id<"courseQuizImages">,
      },
    })),
  };
  const { rerender, component } = setup();
  await flush();
  expect(state.imageRequest).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.startQuiz }),
  );
  await flush();
  await flush();
  expect(state.imageRequest).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.images.enlarge }),
  ).toBeTruthy();
  state.userId = "";
  rerender(component());
  await flush();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  expect(
    screen.queryByRole("img", { name: es.courseQuizzes.images.questionImage }),
  ).toBeNull();
});
