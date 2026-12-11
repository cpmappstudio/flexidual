"use client";

import { useTranslations } from "next-intl";
import { ReusableAlertDialog } from "@/components/ui/reusable-alert-dialog";

export function CourseGradebookConfirmation({
  open,
  onOpenChange,
  onConfirm,
  deleting = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  deleting?: boolean;
}) {
  const t = useTranslations();
  return (
    <ReusableAlertDialog
      open={open}
      onOpenChange={onOpenChange}
      config={{
        title: t(
          deleting
            ? "gradebook.manual.deleteConfirm"
            : "gradebook.manual.discard",
        ),
        description: t(
          deleting
            ? "gradebook.manual.deleteDescription"
            : "gradebook.manual.discardDescription",
        ),
        cancelLabel: t(
          deleting ? "common.cancel" : "gradebook.manual.keepEditing",
        ),
        confirmLabel: t(
          deleting ? "common.delete" : "gradebook.manual.discardAction",
        ),
        variant: deleting ? "destructive" : "default",
        onConfirm,
      }}
    />
  );
}
