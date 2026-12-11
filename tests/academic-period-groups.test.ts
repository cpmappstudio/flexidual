import assert from "node:assert/strict";
import test from "node:test";
import {
  academicPeriodDayCount,
  academicPeriodGroupForDate,
  academicPeriodGroupInputs,
  academicPeriodGroupRanges,
  distributeAcademicPeriodGroups,
  isValidAcademicPeriodGroupDates,
  isValidAcademicPeriodGroups,
  parseAcademicPeriodGroupInputs,
} from "../lib/academic-period-groups";
import { addCivilDays, civilDayNumber } from "../lib/time-zone";

const startDate = "2027-01-01";
const endDate = "2027-01-10";
const name = (number: number) => `Group ${number}`;
const make = (count: number) =>
  distributeAcademicPeriodGroups({ startDate, endDate, count, name });

test("defaults partition every inclusive civil day and total exactly 100 percent", () => {
  const inputs = make(3);
  assert.deepEqual(
    inputs.map((group) => group.endDate),
    ["2027-01-03", "2027-01-06", endDate],
  );
  assert.deepEqual(
    inputs.map((group) => group.percentage),
    ["33.34", "33.33", "33.33"],
  );
  const groups = parseAcademicPeriodGroupInputs(startDate, endDate, inputs)!;
  assert.equal(isValidAcademicPeriodGroups(startDate, endDate, groups), true);
  assert.deepEqual(academicPeriodGroupInputs(groups), inputs);
  assert.deepEqual(
    academicPeriodGroupRanges(startDate, groups).map(
      (group) => group.startDate,
    ),
    [startDate, "2027-01-04", "2027-01-07"],
  );
});

test("all supported counts cover leap years and DST boundaries with at most one day difference", () => {
  for (const [startDate, endDate] of [
    ["2028-01-01", "2028-12-31"],
    ["2027-03-01", "2027-03-31"],
    ["2027-11-01", "2027-11-30"],
  ]) {
    const days = academicPeriodDayCount(startDate, endDate);
    for (let count = 2; count <= days; count++) {
      const inputs = distributeAcademicPeriodGroups({
        startDate,
        endDate,
        count,
        name,
      });
      const groups = parseAcademicPeriodGroupInputs(
        startDate,
        endDate,
        inputs,
      )!;
      assert.ok(groups);
      const ranges = academicPeriodGroupRanges(startDate, groups);
      const lengths = ranges.map(
        (range) =>
          civilDayNumber(range.endDate) - civilDayNumber(range.startDate) + 1,
      );
      assert.equal(
        lengths.reduce((sum, length) => sum + length, 0),
        days,
      );
      assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 1);
      assert.equal(ranges.at(-1)?.endDate, endDate);
      assert.equal(new Set(groups.map((group) => group.id)).size, count);
    }
  }
});

test("range edits keep identities, names and weights; count edits redistribute weights", () => {
  const previous = make(2);
  previous[0].name = "First term";
  previous[0].percentage = "40";
  previous[1].percentage = "60";
  const resized = distributeAcademicPeriodGroups({
    startDate,
    endDate: "2027-01-20",
    count: 2,
    previous,
    name,
  });
  assert.deepEqual(
    resized.map((row) => [row.id, row.name, row.percentage]),
    previous.map((row) => [row.id, row.name, row.percentage]),
  );
  assert.equal(resized[0].endDate, "2027-01-10");
  const expanded = distributeAcademicPeriodGroups({
    startDate,
    endDate,
    count: 3,
    previous,
    name,
  });
  assert.equal(expanded[0].id, previous[0].id);
  assert.equal(expanded[0].name, "First term");
  assert.deepEqual(
    expanded.map((group) => group.percentage),
    ["33.34", "33.33", "33.33"],
  );
});

test("moving one end moves the next start without a gap or a second stored boundary", () => {
  const groups = parseAcademicPeriodGroupInputs(startDate, endDate, make(3))!;
  groups[0].endDate = "2027-01-04";
  const ranges = academicPeriodGroupRanges(startDate, groups);
  assert.equal(ranges[1].startDate, "2027-01-05");
  for (let i = 1; i < ranges.length; i++)
    assert.equal(ranges[i].startDate, addCivilDays(ranges[i - 1].endDate, 1));
  assert.equal(isValidAcademicPeriodGroups(startDate, endDate, groups), true);
});

test("date lookup includes both endpoints without clamping dates outside the period", () => {
  const groups = parseAcademicPeriodGroupInputs(startDate, endDate, make(3))!;
  const period = { startDate, endDate, groups };
  for (const [date, index] of [
    [startDate, 0],
    ["2027-01-03", 0],
    ["2027-01-04", 1],
    ["2027-01-06", 1],
    ["2027-01-07", 2],
    [endDate, 2],
  ] as const)
    assert.equal(academicPeriodGroupForDate(period, date), groups[index].id);
  for (const date of ["2026-12-31", "2027-01-11", "", "2027-02-30"])
    assert.equal(academicPeriodGroupForDate(period, date), undefined);
});

test("out-of-range, unordered, empty or incomplete partitions cannot be saved", () => {
  const groups = parseAcademicPeriodGroupInputs(startDate, endDate, make(2))!;
  for (const invalid of [
    [],
    [groups[1]],
    [{ ...groups[0], endDate: "2026-12-31" }, groups[1]],
    [{ ...groups[0], endDate }, groups[1]],
    [groups[0], { ...groups[1], endDate: "2027-01-09" }],
    [groups[0], { ...groups[1], endDate: "2027-01-11" }],
    [groups[0], { ...groups[1], endDate: "2027-02-30" }],
  ])
    assert.equal(
      isValidAcademicPeriodGroupDates(startDate, endDate, invalid),
      false,
    );
});

test("names, identities and exact integer weights are validated independently of dates", () => {
  const groups = parseAcademicPeriodGroupInputs(startDate, endDate, make(2))!;
  for (const patch of [
    { id: "" },
    { id: groups[1].id },
    { name: " " },
    { name: "x".repeat(101) },
    { weightBps: NaN },
    { weightBps: Infinity },
    { weightBps: 5000.1 },
    { weightBps: -1 },
    { weightBps: 4999 },
  ])
    assert.equal(
      isValidAcademicPeriodGroups(startDate, endDate, [
        { ...groups[0], ...patch },
        groups[1],
      ]),
      false,
    );
  for (const percentage of ["", "NaN", "Infinity", "50.001", "-1", "101"])
    assert.equal(
      parseAcademicPeriodGroupInputs(startDate, endDate, [
        { ...make(2)[0], percentage },
        make(2)[1],
      ]),
      null,
    );
});

test("the existing period duration limit and at least one day per group are preserved", () => {
  assert.equal(academicPeriodDayCount(startDate, "2027-01-02"), 2);
  assert.equal(academicPeriodDayCount(startDate, startDate), 0);
  assert.equal(academicPeriodDayCount(startDate, "2027-01-00"), 0);
  assert.equal(
    academicPeriodDayCount(startDate, addCivilDays(startDate, 400)),
    401,
  );
  assert.equal(
    academicPeriodDayCount(startDate, addCivilDays(startDate, 401)),
    0,
  );
  for (const count of [0, 1, 1.5, 11, NaN, Infinity])
    assert.throws(() => make(count), /INVALID_ACADEMIC_PERIOD_GROUP_COUNT/);
});
