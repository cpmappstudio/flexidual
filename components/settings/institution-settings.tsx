"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  getBrowserTimeZone,
  TimeZoneInput,
} from "@/components/ui/time-zone-input";
import { useSettingsContext } from "@/hooks/use-settings-context";
import { isValidTimeZone } from "@/lib/time-zone";
import { GradingSettings } from "./grading-settings";
import { GradingWeightsSettings } from "./grading-weights-settings";
import { InstitutionLogo } from "./institution-logo";

export function InstitutionSettings() {
  const t = useTranslations("settings.institutionSettings");
  const { context, isLoading } = useSettingsContext();
  const gradingPolicy = useQuery(
    api.academicSettings.getGradingPolicy,
    context?.canViewInstitutionSettings
      ? { schoolId: context.institution._id }
      : "skip",
  );
  const updateInstitution = useMutation(api.schools.updateInstitutionSettings);
  const [name, setName] = React.useState("");
  const [timeZone, setTimeZone] = React.useState("");
  const [isSaving, setIsSaving] = React.useState(false);
  const formId = React.useId();

  const institutionSource = context?.institution;
  const [previousInstitution, setPreviousInstitution] =
    React.useState<typeof institutionSource>();
  if (institutionSource && previousInstitution !== institutionSource) {
    setPreviousInstitution(institutionSource);
    setName(institutionSource.name);
    setTimeZone(institutionSource.timeZone ?? getBrowserTimeZone());
  }

  if (isLoading) {
    return <Skeleton className="h-72 w-full rounded-xl" />;
  }

  if (!context?.canViewInstitutionSettings) {
    return (
      <section className="grid gap-3">
        <h2 className="border-b pb-3 text-xl font-semibold">
          {t("unavailableTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("unavailableDescription")}
        </p>
      </section>
    );
  }

  const institution = context.institution;
  const readOnly = !context.canManageInstitution;
  const hasChanges =
    name.trim().length >= 2 &&
    isValidTimeZone(timeZone) &&
    (name.trim() !== institution.name || timeZone !== institution.timeZone);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!hasChanges) return;

    setIsSaving(true);
    try {
      await updateInstitution({ id: institution._id, name, timeZone });
      toast.success(t("saved"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("saveError"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="grid gap-3">
      <div className="flex items-center justify-between gap-4 border-b pb-3">
        <h2 className="min-w-0 text-xl font-semibold">{t("title")}</h2>
        {!readOnly && (
          <Button
            type="submit"
            form={formId}
            disabled={!hasChanges || isSaving}
          >
            {isSaving && <Loader2 className="animate-spin" />}
            {t("save")}
          </Button>
        )}
      </div>
      <form id={formId} className="grid w-full gap-5" onSubmit={handleSubmit}>
        <div className="grid gap-2">
          <Label htmlFor="institution-name">{t("name")}</Label>
          <Input
            id="institution-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            minLength={2}
            required
            disabled={readOnly}
          />
        </div>
        <InstitutionLogo schoolId={institution._id} readOnly={readOnly} />
        <div className="grid gap-2">
          <Label htmlFor="institution-time-zone">{t("timeZone")}</Label>
          <TimeZoneInput
            id="institution-time-zone"
            value={timeZone}
            onChange={(event) => setTimeZone(event.target.value)}
            placeholder="America/New_York"
            required
            disabled={readOnly}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="institution-slug">{t("identifier")}</Label>
          <Input id="institution-slug" value={institution.slug} disabled />
          <p className="text-xs text-muted-foreground">{t("identifierHint")}</p>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <div>
            <p className="text-sm font-medium">{t("status")}</p>
            <p className="text-xs text-muted-foreground">{t("statusHint")}</p>
          </div>
          <Badge variant={institution.isActive ? "default" : "secondary"}>
            {institution.isActive ? t("active") : t("inactive")}
          </Badge>
        </div>
      </form>
      {gradingPolicy === undefined && <Skeleton className="h-36 w-full" />}
      {gradingPolicy && (
        <GradingSettings
          key={`${institution._id}:${JSON.stringify(gradingPolicy)}`}
          schoolId={institution._id}
          policy={gradingPolicy}
          readOnly={readOnly}
        />
      )}
      <GradingWeightsSettings
        key={institution._id}
        schoolId={institution._id}
        readOnly={readOnly}
      />
    </section>
  );
}
