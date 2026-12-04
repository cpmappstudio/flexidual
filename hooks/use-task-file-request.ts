"use client";

import { useAuthenticatedFileRequest } from "./use-authenticated-file-request";

export function useTaskFileRequest() {
  return useAuthenticatedFileRequest("/course-task-files");
}
