import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";
import { CourseGradebookFinalEntry } from "@/components/teaching/classes/course-gradebook-final-entry";

const save = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useMutation: () => save }));

const students = ["Ana", "Luis", "Zoe"].map((fullName) => ({
  _id: fullName as Id<"users">,
  fullName,
}));
const input = (name: string) =>
  screen.getByLabelText(new RegExp(name)) as HTMLInputElement;
const type = (name: string, value: string) =>
  fireEvent.change(input(name), { target: { value } });
const submit = () => screen.getByRole("button") as HTMLButtonElement;

beforeEach(() => {
  save.mockReset().mockResolvedValue(null);
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebookFinalEntry
        classId={"course" as Id<"classes">}
        groupId="first"
        groupName="Q1"
        students={students}
        policy={{ scaleMax: 100, decimalPlaces: 2, defaultMaxPoints: 100 }}
        table={{ columns: [{ id: "student", accessorKey: "fullName" }] }}
      />
    </NextIntlClientProvider>,
  );
});
afterEach(cleanup);

test("typed grades accept a decimal comma, leave blanks out and are saved together", async () => {
  expect(submit().disabled).toBe(true);
  type("Ana", "88,5");
  type("Zoe", "0");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(submit());
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toMatchObject({
    groupId: "first",
    title: "Final grade",
    grades: [
      { studentId: "Ana", points: 88.5 },
      { studentId: "Zoe", points: 0 },
    ],
  });
});

test("grades outside the scale cannot be saved and failures keep what was typed", async () => {
  type("Ana", "101");
  expect(submit().disabled).toBe(true);
  expect(input("Ana").getAttribute("aria-invalid")).toBe("true");
  type("Ana", "95");
  save.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(submit());
  await screen.findByText(messages.gradebook.manual.saveError);
  expect(input("Ana").value).toBe("95");
});

test("Enter goes to the next student instead of saving an unfinished list", () => {
  input("Ana").focus();
  type("Ana", "90");
  expect(document.activeElement).toBe(input("Ana"));
  expect(fireEvent.keyDown(input("Ana"), { key: "Enter" })).toBe(false);
  expect(document.activeElement).toBe(input("Luis"));
  expect(save).not.toHaveBeenCalled();
});
