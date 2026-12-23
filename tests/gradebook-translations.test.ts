import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "next-intl";
import en from "../messages/en.json";
import es from "../messages/es.json";
import pt from "../messages/pt-BR.json";

for (const [locale, messages] of [
  ["en", en],
  ["es", es],
  ["pt-BR", pt],
] as const) {
  test(`gradebook publication and pending-edit messages resolve in ${locale}`, () => {
    const t = createTranslator({
      locale,
      messages,
      onError: (error) => {
        throw error;
      },
    });
    for (const key of [
      "gradebook.teacher.reviewDrafts",
      "gradebook.teacher.finalPublished",
      "gradebook.workflow.courseFinal",
      "gradebook.teacher.unclassified",
      "gradebook.teacher.unused",
      "gradebook.manual.gradeRange",
      "gradebook.finalEntry.hint",
      "gradebook.finalEntry.save",
      "gradebook.publication.status.ready",
      "gradebook.publication.status.finalWithDrafts",
      "gradebook.publication.status.gradesWithDrafts",
      "gradebook.publication.studentAccess",
      "gradebook.publication.status.updated",
      "gradebook.publication.status.blocked",
      "gradebook.publication.missingGrades",
      "gradebook.publication.otherBlockers",
      "gradebook.publication.confirmTitle",
      "gradebook.publication.notifyStudents",
      "gradebook.manual.pendingChanges",
      "gradebook.manual.unsavedDrafts",
      "gradebook.student.activity",
      "gradebook.categoryFor",
      "gradebook.student.cutGrade",
      "gradebook.student.finalGrade",
      "gradebook.publication.publishFinalGrade",
      "gradebook.publication.updateFinalGrade",
      "gradebook.student.detailsFor",
      "gradebook.student.periodWeight",
      "gradebook.student.noActivities",
      "gradebook.student.noGrades",
      "gradebook.student.availableGrades",
      "gradebook.student.publishedGrades",
      "gradebook.student.publishedAt",
      "gradebook.student.unpublishedFinal",
      "gradebook.student.unpublishedCut",
      "gradebook.student.missingGrade",
      "gradebook.student.submitted",
      "gradebook.student.quizSubmitted",
      "gradebook.student.quizMissing",
      "gradebook.student.quizClosed",
      "gradebook.student.otherActivities",
      "gradebook.student.excluded",
      "gradebook.student.period",
      "gradebook.student.calculation",
      "gradebook.student.earlierSubmission",
      "gradebook.student.weight",
    ] as const) {
      assert.notEqual(
        t(key, {
          count: 2,
          draftCount: 3,
          date: "2026-12-15",
          categories: "Quiz",
          max: 20,
          decimalPlaces: 2,
          total: 4,
          available: 3,
          group: "Quarter 1",
          name: "Quiz",
          category: "Quiz",
          percentage: "35%",
        }),
        key,
      );
    }
  });
}

test("Spanish gradebook copy preserves institutional names and distinguishes saved drafts from pending work", () => {
  const t = createTranslator({ locale: "es", messages: es });
  assert.equal(t("gradebook.group"), "Agrupador del periodo académico");
  assert.equal(
    t("gradebook.teacher.reviewDrafts", { count: 1 }),
    "Revisar 1 borrador",
  );
  assert.equal(
    t("gradebook.teacher.reviewDrafts", { count: 3 }),
    "Revisar 3 borradores",
  );
  assert.equal(t("gradebook.add"), "Añadir nota");
  assert.equal(t("gradebook.manual.create"), "Añadir nota");
  assert.equal(
    t("gradebook.student.cutGrade", { group: "Quarter 1" }),
    "Nota de Quarter 1",
  );
  assert.equal(
    t("gradebook.publication.confirmTitle", { group: "Bimestre 2" }),
    "Publicar Bimestre 2",
  );
  assert.equal(
    t("gradebook.teacher.unclassified", { count: 1 }),
    "1 actividad sin categoría",
  );
  assert.equal(
    t("gradebook.teacher.unclassified", { count: 3 }),
    "3 actividades sin categoría",
  );
  assert.equal(t("courseQuizzes.privateDraft"), t("gradebook.teacher.draft"));
  assert.equal(t("courseQuizzes.reviewUnsaved"), "Cambios sin guardar");
  assert.equal(
    t("gradebook.publication.notifyStudents", { count: 1 }),
    "Recibirá una notificación.",
  );
  assert.equal(
    t("gradebook.publication.notifyStudents", { count: 30 }),
    "Recibirán una notificación.",
  );
});

test("Spanish publication copy distinguishes students from saved drafts", () => {
  const t = createTranslator({ locale: "es", messages: es });
  assert.equal(
    t("gradebook.publication.status.finalWithDrafts", {
      count: 30,
      draftCount: 30,
    }),
    "Se publicarán las notas definitivas de los 30 estudiantes, incluidos los 30 borradores.",
  );
  assert.equal(
    t("gradebook.publication.status.finalWithDrafts", {
      count: 1,
      draftCount: 2,
    }),
    "Se publicará la nota definitiva del estudiante, incluidos los 2 borradores.",
  );
  assert.equal(
    t("gradebook.publication.status.gradesWithDrafts", {
      count: 30,
      draftCount: 1,
    }),
    "Se publicarán las notas de los 30 estudiantes, incluido el borrador.",
  );
});
