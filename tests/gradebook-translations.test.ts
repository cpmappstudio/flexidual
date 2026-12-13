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
      "gradebook.publication.missingGrades",
      "gradebook.publication.otherBlockers",
      "gradebook.publication.confirmTitle",
      "gradebook.publication.notifyStudents",
      "gradebook.manual.pendingChanges",
      "gradebook.manual.unsavedDrafts",
    ] as const) {
      assert.notEqual(t(key, { count: 2, group: "Corte 1" }), key);
    }
  });
}
