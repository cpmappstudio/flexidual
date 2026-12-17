import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [mode, file] = process.argv.slice(2);
assert(
  ["plan", "check", "pilot", "rest", "verify"].includes(mode) && file,
  "Usage: node scripts/repair-assignment-scales.mjs plan|check|pilot|rest|verify snapshot.json",
);
const snapshot = JSON.parse(readFileSync(file, "utf8"));
const tasks = new Map(snapshot.tasks.map((t) => [t.id, t]));
const pilot = "kh7axbgvar07s1bjfg5wx4nj0d8dbtxs";
const low = (r, t) =>
  r?.institutionalScale && r.points > 0 && r.points <= t.grading.maxPoints;
const selected = snapshot.rows.filter(({ grade: g }) => {
  const t = tasks.get(g.taskId);
  return (
    t.grading.maxPoints !== t.grading.scaleMax &&
    (low(g.draft, t) || low(g.published, t)) &&
    [g.draft, g.published].every(
      (r) => !r?.institutionalScale || r.points <= t.grading.maxPoints,
    )
  );
});
const exceptions = snapshot.rows.filter(({ grade: g }) => {
  const t = tasks.get(g.taskId);
  return [g.draft, g.published].some(
    (r) => r?.institutionalScale && r.points > t.grading.maxPoints,
  );
});
assert.equal(selected.length, 297, "Review a changed selection");
assert.equal(exceptions.length, 10, "Review changed exceptions");
assert.equal(
  selected.filter((r) => r.grade.classId === pilot).length,
  43,
  "Review the pilot",
);
console.log(
  "Reviewed selection",
  selected.length,
  "records | Pilot",
  43,
  "| Exceptions",
  exceptions.length,
);
function run(name, args) {
  return JSON.parse(
    execFileSync(
      "./node_modules/.bin/convex",
      ["run", "--prod", "--codegen", "disable", name, JSON.stringify(args)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ),
  );
}
function read() {
  const query = `
    if(await ctx.db.query("courseGradebookPublications").first())throw Error("OFFICIAL_EXISTS");
    const rows=[];
    for(const id of ${JSON.stringify(snapshot.rows.map((r) => r.grade._id))}) {
      const grade=await ctx.db.get(id);
      const history=await ctx.db.query("courseTaskGradeHistory").withIndex("by_gradeId_and_version",q=>q.eq("gradeId",id)).take(101);
      if(history.length===101)throw Error("HISTORY_LIMIT");
      rows.push({grade,history});
    }
    return rows;`;
  return JSON.parse(
    execFileSync(
      "./node_modules/.bin/convex",
      ["run", "--prod", "--codegen", "disable", "--inline-query", query],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ),
  );
}
function check(old, current) {
  assert(current?.grade, "Missing record");
  const g = current.grade,
    before = old.grade;
  assert.equal(g.version, before.version + 1);
  assert.equal(g.lastOperationId, "repair-activity-scale:" + before.version);
  for (const key of ["draft", "published"]) {
    if (!before[key]) {
      assert.deepEqual(g[key], before[key]);
      continue;
    }
    const time = before[key].updatedAt;
    const original = { ...before[key] };
    delete original.institutionalScale;
    delete original.updatedAt;
    const {
      institutionalScale: afterFlag,
      updatedAt: afterTime,
      ...after
    } = g[key];
    assert.deepEqual(
      after,
      original,
      "Score, author, revision or comment changed",
    );
    assert.equal(afterFlag, undefined);
    assert(Number.isFinite(afterTime) && afterTime >= time);
  }
  for (const row of old.history)
    assert.deepEqual(
      current.history.find((h) => h._id === row._id),
      row,
      "Original history changed",
    );
  assert.equal(
    current.history.length,
    old.history.length + (before.published?.institutionalScale ? 1 : 0),
  );
  if (before.published?.institutionalScale) {
    const added = current.history.find((h) => h.version === g.version);
    const result = { ...added };
    for (const key of ["_id", "_creationTime", "gradeId", "version"])
      delete result[key];
    assert.deepEqual(result, g.published);
  }
}
if (mode !== "plan") {
  let current = new Map(read().map((r) => [r.grade._id, r]));
  if (mode === "check") {
    for (const row of snapshot.rows)
      assert.deepEqual(current.get(row.grade._id), row, "Snapshot changed");
    console.log("Production matches the original snapshot.");
    process.exit(0);
  }
  const batch =
    mode === "pilot"
      ? selected.filter((r) => r.grade.classId === pilot)
      : mode === "rest"
        ? selected.filter((r) => r.grade.classId !== pilot)
        : selected;
  if (mode === "rest")
    for (const r of selected.filter((r) => r.grade.classId === pilot))
      check(r, current.get(r.grade._id));
  if (mode !== "verify") {
    const groups = Map.groupBy(batch, (r) => r.grade.classId);
    for (const [classId, rows] of groups) {
      const pending = [];
      for (const r of rows) {
        const now = current.get(r.grade._id);
        if (
          !now.grade.draft?.institutionalScale &&
          !now.grade.published?.institutionalScale
        )
          check(r, now);
        else {
          assert.deepEqual(now, r, "Snapshot is stale. Review this record.");
          pending.push({
            gradeId: r.grade._id,
            version: r.grade.version,
            taskUpdatedAt: tasks.get(r.grade.taskId).updatedAt,
          });
        }
      }
      if (pending.length) {
        const result = run("migration:repairAssignmentScales", {
          schoolId: snapshot.schoolId,
          classId,
          approved: pending,
        });
        assert.deepEqual(
          result,
          pending.map((r) => r.gradeId),
        );
        console.log("Applied", classId, result.length);
      }
    }
    current = new Map(read().map((r) => [r.grade._id, r]));
  }
  for (const r of batch) check(r, current.get(r.grade._id));
  const chosen = new Set(selected.map((r) => r.grade._id));
  for (const r of snapshot.rows.filter((r) => !chosen.has(r.grade._id)))
    assert.deepEqual(
      current.get(r.grade._id),
      r,
      "An excluded record changed. Review concurrent activity.",
    );
  const output = file + "." + mode + "." + Date.now() + ".json";
  writeFileSync(output, JSON.stringify([...current.values()], null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  console.log("Verified", batch.length, "records. Report", output);
}
