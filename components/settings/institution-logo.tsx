"use client";

import { useRef, useState } from "react";
import { useQuery } from "convex/react";
import { ImagePlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAuthenticatedFileRequest } from "@/hooks/use-authenticated-file-request";
import { optimizeUploadImage } from "@/lib/optimize-upload-image";
import { isValidSchoolLogo, SCHOOL_LOGO_ACCEPT } from "@/lib/school-logo";

/** The logo is saved as soon as it is chosen, apart from the form. */
export function InstitutionLogo({
  schoolId,
  readOnly,
}: {
  schoolId: Id<"schools">;
  readOnly: boolean;
}) {
  const t = useTranslations("settings.institutionSettings");
  const logoUrl = useQuery(api.schools.getLogoUrl, { id: schoolId });
  const request = useAuthenticatedFileRequest("/school-logo");
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const upload = async (file: File) => {
    if (!isValidSchoolLogo(file)) {
      toast.error(t("logoInvalid"));
      return;
    }
    setUploading(true);
    try {
      // The report shows it small: a light file keeps every PDF light.
      const logo = await optimizeUploadImage(file, {
        maxDimension: 512,
        type: "image/png",
      });
      await request(
        { schoolId },
        {
          method: "POST",
          body: logo,
          headers: {
            "Content-Type": logo.type,
            "X-File-Size": String(logo.size),
          },
        },
      );
      toast.success(t("logoSaved"));
    } catch (error) {
      console.error("Logo upload failed", error);
      toast.error(t("logoError"));
    } finally {
      setUploading(false);
    }
  };

  if (readOnly && !logoUrl) return null;
  return (
    <div className="grid gap-2">
      {readOnly ? (
        <p className="text-sm font-medium">{t("logo")}</p>
      ) : (
        <Label htmlFor="institution-logo">{t("logo")}</Label>
      )}
      <div className="flex flex-wrap items-center gap-4">
        {logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- signed storage URL
          <img
            src={logoUrl}
            alt=""
            className="size-16 rounded-md border bg-white object-contain p-1"
          />
        )}
        {!readOnly && (
          <>
            <input
              ref={input}
              id="institution-logo"
              type="file"
              accept={SCHOOL_LOGO_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              disabled={uploading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
                event.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={uploading || logoUrl === undefined}
              onClick={() => input.current?.click()}
            >
              {uploading ? (
                <Spinner aria-hidden="true" />
              ) : (
                <ImagePlus aria-hidden="true" />
              )}
              {t(logoUrl ? "logoReplace" : "logoUpload")}
            </Button>
          </>
        )}
      </div>
      {!readOnly && (
        <p className="text-xs text-muted-foreground">{t("logoHint")}</p>
      )}
    </div>
  );
}
