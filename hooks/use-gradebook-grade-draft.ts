"use client";

import { useAuth } from "@clerk/nextjs";
import { z } from "zod";
import {
  readSessionDraft,
  sessionDraftKeys,
  useSessionDraft,
} from "./use-session-draft";

const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const draftSchema = z.object({
  points: z.string().max(128),
  badInput: z.boolean(),
  score: z.object({
    points: z.number().nullable(),
    version,
    comment: z.string().max(2000).optional(),
  }),
  column: z.object({
    version,
    maxPoints: z.number().positive(),
    decimalPlaces: z.number().int().min(0).max(2),
  }),
  operationId: z.string().min(1).max(100),
});

function decode(value: unknown) {
  return draftSchema.safeParse(value).data;
}

function prefix(userId: string) {
  return `flexidual:gradebook-grade:${userId}:`;
}

export function useGradebookGradeDraft(columnId: string, studentId: string) {
  const { userId } = useAuth();
  return useSessionDraft(
    userId ? `${prefix(userId)}${columnId}:${studentId}` : undefined,
    decode,
  );
}

export function hasGradebookGradeDraft(
  userId: string | null | undefined,
  columnIds: ReadonlySet<string>,
  studentIds: ReadonlySet<string>,
) {
  if (!userId) return false;
  const scope = prefix(userId);
  for (const key of sessionDraftKeys()) {
    if (!key.startsWith(scope)) continue;
    const [columnId, studentId] = key.slice(scope.length).split(":");
    if (!columnIds.has(columnId) || !studentIds.has(studentId)) continue;
    try {
      if (decode(JSON.parse(readSessionDraft(key) ?? "null"))) return true;
    } catch {
      // An unreadable value cannot be recovered as a grade edit.
    }
  }
  return false;
}
