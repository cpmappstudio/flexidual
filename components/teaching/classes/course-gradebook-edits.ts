"use client";

import { toast } from "sonner";

export function gradebookEditsSaved(root: ParentNode | null, message: string) {
  const pending = root?.querySelector("[data-pending-grade]");
  if (!pending) return true;
  pending.querySelector<HTMLInputElement>("input")?.focus();
  toast.warning(message);
  return false;
}
