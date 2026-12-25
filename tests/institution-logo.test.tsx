import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, test, vi } from "vitest";
import { InstitutionLogo } from "@/components/settings/institution-logo";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";

const state = vi.hoisted(() => ({
  logoUrl: null as string | null,
  request: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("convex/react", () => ({ useQuery: () => state.logoUrl }));
vi.mock("@/hooks/use-authenticated-file-request", () => ({
  useAuthenticatedFileRequest: () => state.request,
}));
vi.mock("sonner", () => ({
  toast: { success: state.success, error: state.error },
}));
const text = messages.settings.institutionSettings;
const show = (readOnly = false) =>
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <InstitutionLogo
        schoolId={"school" as Id<"schools">}
        readOnly={readOnly}
      />
    </NextIntlClientProvider>,
  );
const choose = (type: string) =>
  fireEvent.change(screen.getByLabelText(text.logo), {
    target: { files: [new File(["logo"], "logo", { type })] },
  });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.logoUrl = null;
  for (const mock of [state.request, state.success, state.error])
    mock.mockReset();
});

test("saves the chosen logo, and refuses a format the report cannot print", async () => {
  show();
  choose("image/svg+xml");
  expect(state.error).toHaveBeenCalledWith(text.logoInvalid);
  expect(state.request).not.toHaveBeenCalled();
  choose("image/png");
  await waitFor(() =>
    expect(state.success).toHaveBeenCalledWith(text.logoSaved),
  );
  expect(state.request).toHaveBeenCalledWith(
    { schoolId: "school" },
    expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "image/png", "X-File-Size": "4" },
    }),
  );
});

test("says when the logo was not saved", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  state.request.mockRejectedValue(new Error("offline"));
  show();
  choose("image/png");
  await waitFor(() => expect(state.error).toHaveBeenCalledWith(text.logoError));
  expect(state.success).not.toHaveBeenCalled();
});

test("whoever cannot edit the institution only sees the logo", () => {
  state.logoUrl = "https://files.test/logo";
  const { container } = show(true);
  expect(container.querySelector("img")).not.toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByText(text.logoHint)).toBeNull();
  cleanup();
  state.logoUrl = null;
  expect(show(true).container.textContent).toBe("");
});
