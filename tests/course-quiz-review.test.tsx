import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FunctionReturnType } from "convex/server";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { api } from "@/convex/_generated/api";
import es from "@/messages/es.json";
import en from "@/messages/en.json";
import pt from "@/messages/pt-BR.json";
import { CourseQuizResults } from "@/components/teaching/classes/course-quiz-results";
import {
  CourseQuizTeacherReview,
  QuizReviewEditor,
} from "@/components/teaching/classes/course-quiz-teacher-review";
import { CourseQuizReviewQuestions } from "@/components/teaching/classes/course-quiz-review-questions";
import { CourseQuizTeacherQuestions } from "@/components/teaching/classes/course-quiz-teacher-questions";

type Review = NonNullable<
  FunctionReturnType<typeof api.courseQuizzes.getReview>
>;
type Grade = FunctionReturnType<typeof api.courseTaskGrades.get>;
const state = vi.hoisted(() => ({
  save: vi.fn(),
  publish: vi.fn(),
  queries: [] as { name: string; args: unknown }[],
  review: undefined as Review | null | undefined,
  grade: undefined as Grade | undefined,
  submittedAt: 1000 as number | undefined,
  mobile: false,
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "teacher" }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => state.mobile }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const name = getFunctionName(ref);
      state.queries.push({ name, args });
      if (args === "skip") return undefined;
      if (name === "courseQuizzes:getReview") return state.review;
      if (name === "courseTaskGrades:get") return state.grade;
      if (name === "courseTaskSubmissions:get")
        return { studentName: "Estudiante", submittedAt: state.submittedAt };
      throw new Error(`Unexpected query ${name}`);
    },
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
      [
        "courseQuizzes:saveReview",
        "courseTaskGrades:saveMissedQuizZero",
      ].includes(getFunctionName(ref))
        ? state.save
        : state.publish,
    usePaginatedQuery: () => ({
      results: [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }),
  };
});
const taskId = "quiz" as Id<"courseTasks">;
const studentId = "student" as Id<"users">;
const q1 = "q1" as Id<"courseQuizQuestions">;
const q2 = "q2" as Id<"courseQuizQuestions">;
const q3 = "q3" as Id<"courseQuizQuestions">;
const grading = { maxPoints: 10, scaleMax: 100, decimalPlaces: 2 };
const makeReview = (): Review => ({
  questions: [
    {
      _id: q1,
      order: 0,
      kind: "single_choice",
      prompt: "Escoge el número",
      maxPoints: 2,
      correctOptionId: "b",
      options: [
        { id: "a", label: "Uno" },
        { id: "b", label: "Dos" },
      ],
    },
    {
      _id: q2,
      order: 1,
      kind: "text",
      prompt: "Explica la suma",
      maxPoints: 4,
    },
    {
      _id: q3,
      order: 2,
      kind: "text",
      prompt: "Explica la resta",
      maxPoints: 4,
    },
  ],
  answers: [
    {
      questionId: q1,
      version: 1,
      answer: { kind: "single_choice", optionId: "b" },
    },
    {
      questionId: q2,
      version: 1,
      answer: { kind: "text", text: "Sumo dos unidades" },
    },
    {
      questionId: q3,
      version: 1,
      answer: { kind: "text", text: "Quito dos unidades" },
    },
  ],
  scores: [
    { questionId: q1, points: 2 },
    { questionId: q2, points: null },
    { questionId: q3, points: null },
  ],
  version: 0,
  submissionRevision: 1,
  grading,
  comment: undefined,
});
const makeGrade = (): Grade => ({
  grading,
  version: 0,
  draft: null,
  published: null,
  needsReview: false,
});
const task = {
  _id: taskId,
  dueAt: 5000,
  quiz: { durationMinutes: 10 },
} as Doc<"courseTasks">;
const key = "flexidual:quiz-review:teacher:quiz:student";
function wrap(child: React.ReactNode, locale = "es", messages = es) {
  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      {child}
    </NextIntlClientProvider>
  );
}
function editor(review = state.review!, grade = state.grade!) {
  return wrap(
    <QuizReviewEditor
      taskId={taskId}
      studentId={studentId}
      timeZone="UTC"
      review={review}
      grade={grade}
      onBusyChange={vi.fn()}
      onPendingChange={vi.fn()}
    />,
  );
}
const score = (number: number) =>
  screen.getByRole<HTMLInputElement>("textbox", {
    name: `Puntaje de la pregunta ${number} (sobre 4)`,
  });
const publishButton = () =>
  screen.getByRole<HTMLButtonElement>("button", {
    name: "Publicar calificación",
  });
function reviewTab(kind: "manualTab" | "automaticTab") {
  const tab = screen.getByRole("tab", {
    name: new RegExp(es.courseQuizzes.review[kind]),
  });
  fireEvent.mouseDown(tab, { button: 0, ctrlKey: false });
  return tab;
}
function savedReview(version = 1, complete = false) {
  const review = makeReview();
  review.version = version;
  review.scores = [
    { questionId: q1, points: 2 },
    { questionId: q2, points: 3 },
    { questionId: q3, points: complete ? 4 : null },
  ];
  const grade = makeGrade();
  grade.version = version;
  grade.draft = {
    points: complete ? 9 : 5,
    submissionRevision: 1,
    updatedAt: 2000,
    authorId: "teacher" as Id<"users">,
  };
  return { review, grade };
}
beforeEach(() => {
  state.review = makeReview();
  state.grade = makeGrade();
  state.queries = [];
  state.save.mockReset().mockResolvedValue(1);
  state.publish.mockReset().mockResolvedValue(2);
  state.submittedAt = 1000;
  state.mobile = false;
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test.each([false, true])(
  "closing a pending review requires confirmation even if browser storage fails (mobile: %s)",
  (mobile) => {
    state.mobile = mobile;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    const onClose = vi.fn();
    render(
      wrap(
        <CourseQuizTeacherReview
          taskId={taskId}
          studentId={studentId}
          timeZone="UTC"
          onClose={onClose}
        />,
      ),
    );
    fireEvent.change(score(2), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: es.courseQuizzes.keepEditing }),
    );
    expect(score(2).value).toBe("3");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(
      screen.getByRole("button", { name: es.courseQuizzes.discardChanges }),
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(state.save).not.toHaveBeenCalled();
  },
);

test("an unchanged review closes without confirmation", () => {
  const onClose = vi.fn();
  render(
    wrap(
      <CourseQuizTeacherReview
        taskId={taskId}
        studentId={studentId}
        timeZone="UTC"
        onClose={onClose}
      />,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("shows saved answers and automatic scores, allowing only text grading", () => {
  render(editor());
  expect(screen.getAllByRole("textbox", { name: /Puntaje/ })).toHaveLength(2);
  expect(screen.queryByText("Escoge el número")).toBeNull();
  reviewTab("automaticTab");
  expect(screen.getByText("2 / 2")).toBeTruthy();
  expect(screen.getByText("Dos")).toBeTruthy();
  expect(screen.queryByText("Uno")).toBeNull();
  expect(screen.queryByRole("textbox", { name: /Puntaje/ })).toBeNull();
  expect(screen.getAllByText(es.courseQuizzes.correctAnswer)).toHaveLength(1);
  reviewTab("manualTab");
  expect(screen.getAllByRole("textbox", { name: /Puntaje/ })).toHaveLength(2);
  expect(publishButton().disabled).toBe(true);
});
test("each manual response is read before its score field and keeps the required label", () => {
  render(editor());
  const input = score(2);
  const row = input.closest("li")!;
  const answer = within(row).getByText("Sumo dos unidades");
  expect(within(row).getByText(es.courseQuizzes.studentAnswer)).toBeTruthy();
  expect(
    answer.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(input.getAttribute("aria-required")).toBe("true");
  expect(
    row.querySelector(`label[for="${input.id}"] .text-destructive`)
      ?.textContent,
  ).toBe("*");
});
test("switching grading tabs preserves zero and partial scores without saving or publishing", async () => {
  render(editor());
  expect(
    screen
      .getByRole("tab", { name: /Calificación manual/ })
      .getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.change(score(2), { target: { value: "0" } });
  reviewTab("automaticTab");
  expect(publishButton().disabled).toBe(true);
  expect(state.save).not.toHaveBeenCalled();
  reviewTab("manualTab");
  expect(score(2).value).toBe("0");
  fireEvent.change(score(3), { target: { value: "4" } });
  reviewTab("automaticTab");
  expect(screen.getByText("60 / 100")).toBeTruthy();
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
  expect(state.save.mock.calls[0][0]).toMatchObject({
    publish: true,
    scores: [
      { questionId: q2, points: 0 },
      { questionId: q3, points: 4 },
    ],
  });
});
test.each(["text", "single_choice"] as const)(
  "only one grading tab is shown for a %s-only quiz",
  (kind) => {
    const review = makeReview();
    review.questions = review.questions.filter(
      (question) => question.kind === kind,
    );
    render(editor(review));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("tab").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab").textContent).toContain(
      kind === "text"
        ? es.courseQuizzes.review.manualTab
        : es.courseQuizzes.review.automaticTab,
    );
    expect(screen.queryAllByRole("textbox", { name: /Puntaje/ })).toHaveLength(
      kind === "text" ? 2 : 0,
    );
  },
);
test("incorrect selections show the student's answer and the full key, with options available on request", () => {
  const review = makeReview();
  review.questions[0] = {
    _id: q1,
    order: 0,
    kind: "multiple_choice",
    prompt: "Animales",
    maxPoints: 2,
    options: [
      { id: "cat", label: "Gato" },
      { id: "lion", label: "León" },
      { id: "dog", label: "Perro" },
    ],
    correctOptionIds: ["cat", "dog"],
  };
  review.answers[0].answer = {
    kind: "multiple_choice",
    optionIds: ["cat", "lion"],
  };
  review.scores[0].points = 0;
  render(editor(review));
  reviewTab("automaticTab");
  const panel = screen.getByRole("tabpanel");
  expect(within(panel).getByText("Gato y León")).toBeTruthy();
  expect(within(panel).getByText("Gato y Perro")).toBeTruthy();
  expect(
    within(panel).getByText(es.courseQuizzes.review.correctAnswers + ":"),
  ).toBeTruthy();
  expect(panel.querySelector('[data-slot="badge"]')).toBeNull();
  expect(within(panel).queryByText("León")).toBeNull();
  fireEvent.click(
    within(panel).getByRole("button", { name: /Ver todas las opciones/ }),
  );
  expect(within(panel).getByText("León")).toBeTruthy();
  expect(
    within(panel)
      .getByRole("button", { name: /Ocultar opciones/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});
test("an unanswered choice shows its key without pretending the student selected it", () => {
  const review = makeReview();
  review.answers[0].answer = { kind: "single_choice", optionId: null };
  review.scores[0].points = 0;
  render(editor(review));
  reviewTab("automaticTab");
  expect(screen.getByText(es.courseQuizzes.unanswered)).toBeTruthy();
  expect(screen.getByText(es.courseQuizzes.studentAnswer)).toBeTruthy();
  expect(screen.getByText(es.courseQuizzes.correctAnswer + ":")).toBeTruthy();
  expect(screen.getByText("Dos")).toBeTruthy();
});
test("a blank open answer keeps its zero score and never asks for a manual score", () => {
  const review = makeReview();
  review.answers[1].answer = { kind: "text", text: "   " };
  review.scores[1].points = 0;
  render(editor(review));
  expect(screen.getAllByRole("textbox", { name: /Puntaje/ })).toHaveLength(1);
  expect(screen.getByText("0 / 4")).toBeTruthy();
  expect(screen.getByText(es.courseQuizzes.review.gradePending)).toBeTruthy();
  expect(screen.getByText(es.courseQuizzes.unanswered)).toBeTruthy();
});
test("invalid manual scores identify the field and the allowed precision", () => {
  render(editor());
  fireEvent.change(score(2), { target: { value: "0.001" } });
  expect(score(2).getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toBe(
    "Ingresa un puntaje entre 0 y 4, con hasta 2 decimales.",
  );
  expect(score(2).getAttribute("aria-describedby")).toBe(
    screen.getByRole("alert").id,
  );
  expect(
    score(2)
      .closest('[data-slot="input-group"]')
      ?.parentElement?.contains(screen.getByRole("alert")),
  ).toBe(true);
  expect(publishButton().disabled).toBe(true);
});
test("the optional comment stays intact when collapsed and when switching tabs", async () => {
  const review = savedReview(1, true).review;
  review.comment = "Comentario previo";
  render(editor(review, { ...makeGrade(), version: review.version }));
  const label = es.courseQuizzes.review.comment;
  fireEvent.change(screen.getByRole("textbox", { name: label }), {
    target: { value: "Comentario actualizado" },
  });
  fireEvent.click(screen.getByRole("button", { name: label }));
  reviewTab("automaticTab");
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: label }).value,
  ).toBe("Comentario actualizado");
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
  expect(state.save.mock.calls[0][0]).toMatchObject({
    publish: true,
    comment: "Comentario actualizado",
  });
});
test("the general comment belongs to the shared footer, outside the question tabs and scroll area", () => {
  render(editor());
  const button = screen.getByRole("button", {
    name: es.courseQuizzes.review.comment,
  });
  expect(button.closest('[data-slot="tabs"]')).toBeNull();
  expect(button.closest(".overflow-y-auto")).toBeNull();
  const footer = button.closest("form")!.lastElementChild!;
  expect(footer.contains(button)).toBe(true);
  expect(footer.contains(publishButton())).toBe(true);
  expect(
    screen.queryByRole("button", { name: /Historial|history/i }),
  ).toBeNull();
});
test("a partial review cannot publish and never offers a draft action", () => {
  render(editor());
  fireEvent.change(score(2), { target: { value: "3" } });
  expect(screen.getByText(es.courseQuizzes.partialReviewHint)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Guardar borrador/ })).toBeNull();
  expect(publishButton().disabled).toBe(true);
  fireEvent.submit(publishButton().closest("form")!);
  expect(state.save).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(key)).toBeNull();
});
test("a saved partial review cannot publish", () => {
  const { review, grade } = savedReview();
  render(editor(review, grade));
  expect(publishButton().disabled).toBe(true);
  expect(screen.getByText(es.courseQuizzes.privateDraft)).toBeTruthy();
});
test("publishes a complete saved review in one atomic review request", async () => {
  const { review, grade } = savedReview(1, true);
  render(editor(review, grade));
  expect(screen.getByText("90 / 100")).toBeTruthy();
  expect(publishButton().disabled).toBe(false);
  fireEvent.click(publishButton());
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  expect(state.publish).not.toHaveBeenCalled();
  expect(state.save).toHaveBeenCalledWith(
    expect.objectContaining({
      taskId,
      studentId,
      expectedVersion: 1,
      expectedSubmissionRevision: 1,
      expectedGrading: grading,
      publish: true,
    }),
  );
});
test("unsaved changes can publish the current complete review directly", async () => {
  const { review, grade } = savedReview(1, true);
  render(editor(review, grade));
  fireEvent.change(score(2), { target: { value: "2" } });
  expect(publishButton().disabled).toBe(false);
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  expect(state.save.mock.calls[0][0]).toMatchObject({
    publish: true,
    expectedVersion: 1,
    scores: [
      { questionId: q2, points: 2 },
      { questionId: q3, points: 4 },
    ],
  });
});

test.each(["-1", "5", "1.001"])(
  "rejects invalid question score %s",
  (value) => {
    render(editor());
    fireEvent.change(score(2), { target: { value } });
    expect(score(2).getAttribute("aria-invalid")).toBe("true");
    expect(publishButton().disabled).toBe(true);
  },
);
test("unanswered text is zero without a grading input", async () => {
  state.review!.answers = state.review!.answers.filter(
    ({ questionId }) => questionId !== q3,
  );
  state.review!.scores[2].points = 0;
  render(editor());
  expect(screen.getAllByRole("textbox", { name: /Puntaje/ })).toHaveLength(1);
  fireEvent.change(score(2), { target: { value: "3.25" } });
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalled());
  expect(state.save.mock.calls[0][0].scores).toEqual([
    { questionId: q2, points: 3.25 },
    { questionId: q3, points: 0 },
  ]);
});
test("a timed-out quiz with blank answers can be saved once after cut publication", async () => {
  const review = state.review!;
  review.answers = [];
  for (const score of review.scores) score.points = 0;
  const grade = { ...state.grade!, cutPublished: true as const };
  const view = render(editor(review, grade));
  const save = () =>
    screen.getByRole<HTMLButtonElement>("button", {
      name: es.courseQuizzes.save,
    });
  fireEvent.click(save());
  await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
  expect(state.save.mock.calls[0][0]).toMatchObject({
    publish: false,
    scores: [
      { questionId: q2, points: 0 },
      { questionId: q3, points: 0 },
    ],
  });
  const saved = savedReview(1, true);
  view.rerender(
    editor(
      { ...review, version: 1 },
      {
        ...grade,
        version: 1,
        draft: { ...saved.grade.draft!, points: 0 },
      },
    ),
  );
  expect(save().disabled).toBe(true);
  expect(screen.getByText(es.grading.cutUpdateHint)).toBeTruthy();
});

test("a correction to a published cut is saved privately from the quiz review", async () => {
  const { review, grade } = savedReview(1, true);
  render(
    editor(review, {
      ...grade,
      cutPublished: true,
      published: grade.draft,
      draft: null,
    }),
  );
  expect(screen.queryByRole("button", { name: es.grading.publish })).toBeNull();
  expect(screen.queryByText(es.grading.cutUpdateHint)).toBeNull();
  fireEvent.change(score(2), { target: { value: "2" } });
  expect(screen.getByText(es.grading.cutUpdateHint)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: es.courseQuizzes.save }));
  await waitFor(() =>
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        publish: false,
        expectedVersion: 1,
      }),
    ),
  );
});

test("leaving without publishing discards local edits when the panel is reopened", () => {
  const view = render(editor());
  fireEvent.change(score(2), { target: { value: "3" } });
  view.unmount();
  render(editor());
  expect(score(2).value).toBe("");
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(publishButton().disabled).toBe(true);
});
test("preserves a failed publication and retries the same operation", async () => {
  state.save.mockRejectedValueOnce(new Error("network"));
  render(editor());
  fireEvent.change(score(2), { target: { value: "3" } });
  fireEvent.change(score(3), { target: { value: "4" } });
  fireEvent.click(publishButton());
  await screen.findByRole("alert");
  const first = state.save.mock.calls[0][0];
  expect(score(2).value).toBe("3");
  expect(sessionStorage.getItem(key)).toBeNull();
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.save.mock.calls[1][0].operationId).toBe(first.operationId);
});
test("concurrent saved changes preserve local work and require explicit recovery", async () => {
  const view = render(editor());
  fireEvent.change(score(2), { target: { value: "3" } });
  const remote = makeReview();
  remote.version = 1;
  remote.scores[1].points = 1;
  view.rerender(editor(remote, { ...makeGrade(), version: 1 }));
  expect(score(2).value).toBe("3");
  expect(score(2).readOnly).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.keepReviewChanges }),
  );
  expect(score(2).readOnly).toBe(false);
  fireEvent.change(score(3), { target: { value: "4" } });
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalled());
  expect(state.save.mock.calls[0][0].expectedVersion).toBe(1);
});
test("changed grading context cannot rebase unpublished changes", () => {
  const view = render(editor());
  fireEvent.change(score(2), { target: { value: "3" } });
  const review = makeReview();
  review.grading = { ...grading, scaleMax: 5 };
  view.rerender(editor(review));
  expect(
    screen.queryByRole("button", { name: es.courseQuizzes.keepReviewChanges }),
  ).toBeNull();
  expect(publishButton().disabled).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Cargar versión actual" }),
  );
  expect(score(2).value).toBe("");
});
test("a confirmed publication clears local changes even if its response was lost", async () => {
  state.save.mockRejectedValueOnce(new Error("response lost"));
  const view = render(editor());
  fireEvent.change(score(2), { target: { value: "3" } });
  fireEvent.change(score(3), { target: { value: "4" } });
  fireEvent.click(publishButton());
  await screen.findByRole("alert");
  const { review, grade } = savedReview(1, true);
  grade.published = grade.draft;
  grade.draft = null;
  view.rerender(editor(review, grade));
  await waitFor(() => expect(publishButton().disabled).toBe(true));
  expect(score(2).value).toBe("3");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  const beforeUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(beforeUnload);
  expect(beforeUnload.defaultPrevented).toBe(false);
});
test("waits for matching reactive grade and review versions before publishing", () => {
  const { review, grade } = savedReview(2, true);
  render(editor(review, { ...grade, version: 1 }));
  expect(publishButton().disabled).toBe(true);
  expect(score(2).readOnly).toBe(true);
});
test("a missed quiz offers individual access or a zero draft without opening the question editor", async () => {
  state.submittedAt = undefined;
  state.grade = { ...makeGrade(), missedQuiz: { canGrant: true } };
  render(
    wrap(
      <CourseQuizTeacherReview
        taskId={taskId}
        studentId={studentId}
        timeZone="UTC"
        onClose={vi.fn()}
      />,
    ),
  );
  expect(
    screen.getByRole("button", { name: es.courseQuizzes.access.action }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.gradeZero }),
  );
  await waitFor(() =>
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId,
        studentId,
        expectedVersion: 0,
        expectedSubmissionRevision: 0,
      }),
    ),
  );
  expect(state.publish).not.toHaveBeenCalled();
});
test("reviewing an unsubmitted deep link does not request questions", () => {
  state.submittedAt = undefined;
  render(
    wrap(
      <CourseQuizTeacherReview
        taskId={taskId}
        studentId={studentId}
        timeZone="UTC"
        onClose={vi.fn()}
      />,
    ),
  );
  expect(screen.getByText(es.courseQuizzes.reviewAfterSubmission)).toBeTruthy();
  expect(
    state.queries.some(({ name }) => name === "courseQuizzes:getReview"),
  ).toBe(false);
});
test("warns before unloading local unsaved work", () => {
  render(editor());
  fireEvent.change(score(2), { target: { value: "3" } });
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});
test("published totals stay visible while a new private review is edited", () => {
  const { review, grade } = savedReview(1, true);
  grade.published = { ...grade.draft!, points: 9 };
  grade.draft = null;
  render(editor(review, grade));
  expect(screen.getAllByText("90 / 100")).toHaveLength(1);
  fireEvent.change(score(2), { target: { value: "2" } });
  expect(screen.getByText("90 / 100")).toBeTruthy();
  expect(screen.getByText("80 / 100")).toBeTruthy();
  expect(publishButton().disabled).toBe(false);
});
test("editing only the comment does not repeat the same published grade", async () => {
  const { review, grade } = savedReview(1, true);
  grade.published = grade.draft;
  grade.draft = null;
  render(editor(review, grade));
  fireEvent.click(
    screen.getByRole("button", { name: es.courseQuizzes.review.comment }),
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: es.courseQuizzes.review.comment }),
    { target: { value: "Buen procedimiento" } },
  );
  expect(screen.getAllByText("90 / 100")).toHaveLength(1);
  expect(screen.queryByText(es.courseQuizzes.publishedGrade)).toBeNull();
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
  expect(state.save.mock.calls[0][0]).toMatchObject({
    publish: true,
    comment: "Buen procedimiento",
  });
});
test("publication retry keeps its operation ID", async () => {
  state.save.mockRejectedValueOnce(new Error("network"));
  const { review, grade } = savedReview(1, true);
  render(editor(review, grade));
  fireEvent.click(publishButton());
  await screen.findByRole("alert");
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.save.mock.calls[0][0].operationId).toBe(
    state.save.mock.calls[1][0].operationId,
  );
});
test.each([undefined, 4999])(
  "does not request keys until the global closing marker matches: %s",
  (closedAt) => {
    render(
      wrap(
        <CourseQuizResults
          timeZone="UTC"
          task={{ ...task, quiz: { durationMinutes: 10, closedAt } }}
        />,
      ),
    );
    expect(state.queries.every(({ args }) => args === "skip")).toBe(true);
    expect(screen.queryByText(es.courseQuizzes.correctAnswer)).toBeNull();
  },
);
test("global close displays keys and published breakdown without editing controls", () => {
  state.review = savedReview(1, true).review;
  render(
    wrap(
      <CourseQuizResults
        timeZone="UTC"
        task={{ ...task, quiz: { durationMinutes: 10, closedAt: task.dueAt } }}
      />,
    ),
  );
  expect(screen.getByText(es.courseQuizzes.correctAnswer)).toBeTruthy();
  expect(screen.getByText("3 / 4")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: /Puntaje/ })).toBeNull();
  expect(state.queries.at(-1)?.args).toEqual({ taskId });
});

test("multiple choice review shows every selection and key and never exposes a grading input", () => {
  state.review!.questions[0] = {
    _id: q1,
    order: 0,
    kind: "multiple_choice",
    prompt: "Animales domésticos",
    maxPoints: 2,
    options: [
      { id: "cat", label: "Gato" },
      { id: "lion", label: "León" },
      { id: "dog", label: "Perro" },
    ],
    correctOptionIds: ["cat", "dog"],
  };
  state.review!.answers[0] = {
    questionId: q1,
    version: 1,
    answer: { kind: "multiple_choice", optionIds: ["dog", "cat"] },
  };
  const s = render(editor());
  expect(screen.getAllByRole("textbox", { name: /Puntaje/ })).toHaveLength(2);
  expect(screen.queryByText("Gato")).toBeNull();
  reviewTab("automaticTab");
  expect(screen.getByText("Gato y Perro")).toBeTruthy();
  expect(screen.queryByText(es.courseQuizzes.review.correctAnswers)).toBeNull();
  expect(screen.queryByRole("textbox", { name: /Puntaje/ })).toBeNull();
  s.unmount();
  render(
    wrap(
      <CourseQuizResults
        timeZone="UTC"
        task={{ ...task, quiz: { durationMinutes: 10, closedAt: task.dueAt } }}
      />,
    ),
  );
  const row = screen.getByText("Animales domésticos").closest("li")!;
  expect(within(row).getByText(es.courseQuizzes.yourAnswer)).toBeTruthy();
  expect(within(row).getByText("Gato y Perro")).toBeTruthy();
  expect(within(row).getByText(es.courseQuizzes.correctAnswer)).toBeTruthy();
  expect(row.querySelector('[data-slot="badge"]')).toBeNull();
  fireEvent.click(
    within(row).getByRole("button", { name: /Ver todas las opciones/ }),
  );
  expect(within(row).getByText("Gato")).toBeTruthy();
  expect(within(row).getByText("Perro")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: /Puntaje/ })).toBeNull();
});
test("student results keep attempt order, question scores and long written answers without grading controls", () => {
  const review = savedReview(1, true).review;
  review.questions.reverse();
  const text =
    "Primero sumé dos unidades.\nDespués comprobé el resultado con una resta.";
  review.answers[2].answer = { kind: "text", text };
  render(wrap(<CourseQuizReviewQuestions review={review} />));
  const row = screen.getByText("Explica la resta").closest("li")!;
  expect(row.value).toBe(1);
  expect(
    within(row).getByText(text, { normalizer: (value) => value }),
  ).toBeTruthy();
  expect(within(row).getByText("4 / 4")).toBeTruthy();
  expect(within(row).getByText(es.courseQuizzes.yourAnswer)).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: /Puntaje/ })).toBeNull();
  expect(screen.queryByRole("tablist")).toBeNull();
});
test("student incorrect multiple selection displays the complete key once and a zero score", () => {
  const review = makeReview();
  review.questions[0] = {
    _id: q1,
    order: 0,
    kind: "multiple_choice",
    prompt: "Animales domésticos",
    maxPoints: 2,
    options: [
      { id: "cat", label: "Gato" },
      { id: "lion", label: "León" },
      { id: "dog", label: "Perro" },
    ],
    correctOptionIds: ["cat", "dog"],
  };
  review.answers[0].answer = {
    kind: "multiple_choice",
    optionIds: ["cat", "lion"],
  };
  review.scores[0].points = 0;
  render(wrap(<CourseQuizReviewQuestions review={review} />));
  const row = screen.getByText("Animales domésticos").closest("li")!;
  expect(within(row).getByText("Gato y León")).toBeTruthy();
  expect(within(row).getByText("Gato y Perro")).toBeTruthy();
  expect(
    within(row).getByText(es.courseQuizzes.review.incorrectAnswer),
  ).toBeTruthy();
  expect(within(row).getByText("0 / 2")).toBeTruthy();
  expect(row.querySelector('[data-slot="badge"]')).toBeNull();
  expect(screen.queryByRole("textbox", { name: /Puntaje/ })).toBeNull();
});
test("at close unpublished results hide all answers, keys and scores behind one pending message", () => {
  state.review = null;
  render(
    wrap(
      <CourseQuizResults
        timeZone="UTC"
        task={{ ...task, quiz: { durationMinutes: 10, closedAt: task.dueAt } }}
      />,
    ),
  );
  expect(screen.getByRole("status").textContent).toBe(
    es.courseQuizzes.gradePending,
  );
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.queryByRole("heading")).toBeNull();
  expect(screen.queryByText(es.courseQuizzes.correctAnswer)).toBeNull();
  expect(screen.queryByText("2 / 2")).toBeNull();
});
test("loading results do not show stale keys", () => {
  state.review = undefined;
  render(
    wrap(
      <CourseQuizResults
        timeZone="UTC"
        task={{ ...task, quiz: { durationMinutes: 10, closedAt: task.dueAt } }}
      />,
    ),
  );
  expect(screen.queryByText(es.courseQuizzes.correctAnswer)).toBeNull();
});
test.each([
  ["en", en],
  ["pt-BR", pt],
] as const)("review copy renders in %s", (locale, messages) => {
  render(
    wrap(
      <QuizReviewEditor
        taskId={taskId}
        studentId={studentId}
        timeZone="UTC"
        review={state.review!}
        grade={state.grade!}
        onBusyChange={vi.fn()}
        onPendingChange={vi.fn()}
      />,
      locale,
      messages as typeof es,
    ),
  );
  expect(
    screen.getByRole("button", { name: messages.grading.publish }),
  ).toBeTruthy();
});
test("individual review uses the attempt order and saves manual points by question ID", async () => {
  state.review!.questions.reverse();
  render(editor());
  expect(score(1).value).toBe("");
  fireEvent.change(score(1), { target: { value: "1" } });
  fireEvent.change(score(2), { target: { value: "3" } });
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
  expect(state.save.mock.calls[0][0].scores).toEqual([
    { questionId: q3, points: 1 },
    { questionId: q2, points: 3 },
  ]);
});

test.each(["teacher", "student"] as const)(
  "review copy protection respects the audience (%s)",
  (audience) => {
    const s = render(
      wrap(
        audience === "student" ? (
          <CourseQuizReviewQuestions review={state.review!} />
        ) : (
          <CourseQuizTeacherQuestions
            review={state.review!}
            onTabChange={vi.fn()}
            editor={{ scores: {}, readOnly: false, onChange: vi.fn() }}
          />
        ),
      ),
    );
    const prompt = screen.getByText("Explica la suma");
    const range = document.createRange();
    range.selectNodeContents(prompt);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(
      s.container.querySelector("ol")!.classList.contains("select-none"),
    ).toBe(audience === "student");
    expect(fireEvent.copy(document)).toBe(audience === "teacher");
    selection.removeAllRanges();
  },
);

test("a complete unsaved review can publish at closing without saving a draft first", async () => {
  const grade = { ...makeGrade(), availableAt: 5000 };
  render(editor(makeReview(), grade));
  fireEvent.change(score(2), { target: { value: "3" } });
  fireEvent.change(score(3), { target: { value: "4" } });
  const publish = screen.getByRole<HTMLButtonElement>("button", {
    name: es.courseQuizzes.publishAtClose,
  });
  expect(publish.disabled).toBe(false);
  expect(screen.getByText(es.courseQuizzes.reviewUnsaved)).toBeTruthy();
  expect(
    screen.getByText(
      /El quiz se cerrará el .*Entonces el estudiante verá su nota y las respuestas correctas/,
    ),
  ).toBeTruthy();
  fireEvent.click(publish);
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  expect(state.save.mock.calls[0][0]).toMatchObject({
    publish: true,
    expectedVersion: 0,
    scores: [
      { questionId: q2, points: 3 },
      { questionId: q3, points: 4 },
    ],
  });
  expect(state.publish).not.toHaveBeenCalled();
  await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());
});

test("prepared grades show a scheduled status until the server releases them", () => {
  const { review, grade } = savedReview(2, true);
  grade.published = grade.draft;
  grade.draft = null;
  grade.availableAt = Date.UTC(2026, 11, 28, 18);
  const view = render(editor(review, grade));
  expect(screen.queryByText(es.courseQuizzes.preparedGrade)).toBeNull();
  const notice = /^Publicación programada para el 28 .*2026.*18:00/;
  expect(screen.getByText(notice)).toBeTruthy();
  expect(
    screen.queryByText(
      /El quiz se cerrará el .*Entonces el estudiante verá su nota y las respuestas correctas/,
    ),
  ).toBeNull();
  expect(screen.queryByText(es.courseQuizzes.publishedGrade)).toBeNull();
  const publishAtClose = () =>
    screen.queryByRole<HTMLButtonElement>("button", {
      name: es.courseQuizzes.publishAtClose,
    });
  expect(publishAtClose()).toBeNull();
  fireEvent.change(score(2), { target: { value: "2" } });
  expect(screen.queryByText(notice)).toBeNull();
  expect(publishAtClose()?.disabled).toBe(false);
  fireEvent.change(score(2), { target: { value: "3" } });
  expect(screen.getByText(notice)).toBeTruthy();
  expect(publishAtClose()).toBeNull();
  view.rerender(editor(review, { ...grade, availableAt: undefined }));
  expect(screen.queryByText(es.courseQuizzes.publishedGrade)).toBeNull();
  expect(screen.getByText(es.courseQuizzes.gradePublished)).toBeTruthy();
  expect(screen.queryByText(notice)).toBeNull();
});

test.each([false, true])(
  "browser back asks before discarding unpublished changes (leave: %s)",
  (leave) => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(leave);
    const view = render(editor());
    const clean = new Event("navigate", { cancelable: true });
    Object.assign(clean, { navigationType: "traverse" });
    navigation.dispatchEvent(clean);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.change(score(2), { target: { value: "3" } });
    const back = new Event("navigate", { cancelable: true });
    Object.assign(back, { navigationType: "traverse" });
    navigation.dispatchEvent(back);
    expect(confirm).toHaveBeenCalledWith(
      es.courseQuizzes.leaveReviewDescription,
    );
    expect(back.defaultPrevented).toBe(!leave);
    expect(score(2).value).toBe("3");
    view.unmount();
    const unmounted = new Event("navigate", { cancelable: true });
    Object.assign(unmounted, { navigationType: "traverse" });
    navigation.dispatchEvent(unmounted);
    expect(confirm).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  },
);

test("score fields have no native increments and keep focus and value when scrolling or pressing arrows", () => {
  render(editor());
  const input = score(2);
  expect(input.type).toBe("text");
  expect(input.inputMode).toBe("decimal");
  fireEvent.change(input, { target: { value: "3" } });
  input.focus();
  fireEvent.wheel(input, { deltaY: 120 });
  fireEvent.keyDown(input, { key: "ArrowUp" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.value).toBe("3");
  expect(document.activeElement).toBe(input);
  expect(state.save).not.toHaveBeenCalled();
});
test.each(["3.25", "3,25"])(
  "typed decimal score %s is preserved when publishing",
  async (value) => {
    render(editor());
    fireEvent.change(score(2), { target: { value } });
    expect(score(2).value).toBe("3.25");
    fireEvent.change(score(3), { target: { value: "4" } });
    fireEvent.click(publishButton());
    await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
    expect(state.save.mock.calls[0][0].scores).toEqual([
      { questionId: q2, points: 3.25 },
      { questionId: q3, points: 4 },
    ]);
  },
);
test.each(["text", "0x2", "1e2"])(
  "score fields reject non-decimal notation: %s",
  (value) => {
    render(editor());
    fireEvent.change(score(2), { target: { value: "2" } });
    fireEvent.change(score(2), { target: { value } });
    expect(score(2).value).toBe("2");
  },
);

test("editing a published score preserves a decimal separator until its fraction is typed", async () => {
  const { review, grade } = savedReview(1, true);
  grade.published = grade.draft;
  grade.draft = null;
  render(editor(review, grade));
  expect(score(2).value).toBe("3");
  fireEvent.change(score(2), { target: { value: "3." } });
  expect(score(2).value).toBe("3.");
  fireEvent.change(score(2), { target: { value: "3.5" } });
  expect(score(2).value).toBe("3.5");
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
  expect(state.save.mock.calls[0][0].scores).toContainEqual({
    questionId: q2,
    points: 3.5,
  });
});
test("editing a published comment preserves the space needed to append another word", async () => {
  const { review, grade } = savedReview(1, true);
  review.comment = "Buen trabajo";
  grade.published = { ...grade.draft!, comment: review.comment };
  grade.draft = null;
  render(editor(review, grade));
  const comment = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: es.courseQuizzes.review.comment,
  });
  fireEvent.change(comment, { target: { value: "Buen trabajo " } });
  expect(comment.value).toBe("Buen trabajo ");
  fireEvent.change(comment, {
    target: { value: "Buen trabajo con las sumas" },
  });
  expect(comment.value).toBe("Buen trabajo con las sumas");
  fireEvent.click(publishButton());
  await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
  expect(state.save.mock.calls[0][0].comment).toBe(
    "Buen trabajo con las sumas",
  );
});
