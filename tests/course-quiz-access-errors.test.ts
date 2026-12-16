import assert from "node:assert/strict";
import test from "node:test";
import { ConvexError } from "convex/values";
import { parseConvexError } from "../lib/error-utils";

test("quiz access date errors keep their code for the form's date message", () => {
  assert.deepEqual(
    parseConvexError(new ConvexError("INVALID_QUIZ_ACCESS_DATES")),
    {
      code: "INVALID_QUIZ_ACCESS_DATES",
    },
  );
});
