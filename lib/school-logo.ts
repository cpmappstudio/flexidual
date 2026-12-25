// The formats the PDF of a grade report can embed.
export const SCHOOL_LOGO_ACCEPT = "image/png,image/jpeg";
export const MAX_SCHOOL_LOGO_BYTES = 2 * 1024 * 1024;

export function isValidSchoolLogo({
  type,
  size,
}: {
  type: string;
  size: number;
}) {
  return (
    SCHOOL_LOGO_ACCEPT.split(",").includes(type) &&
    size > 0 &&
    size <= MAX_SCHOOL_LOGO_BYTES
  );
}
