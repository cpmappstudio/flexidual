import { useTranslations } from "next-intl";
import { isPlatformGradingCategory } from "@/lib/grading-weights";

// Platform categories are named by the interface language; a school names its own.
export function useGradingCategoryName() {
  const t = useTranslations();
  return (category?: string, name?: string) =>
    category && isPlatformGradingCategory(category)
      ? t(`grading.weights.categories.${category}`)
      : (name ?? t("grading.weights.unclassified"));
}
