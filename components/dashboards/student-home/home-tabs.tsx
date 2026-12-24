import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  pageTabClassName,
  pageTabsListClassName,
} from "@/components/underlined-tabs";
import { cn } from "@/lib/utils";

export type HomeTab = {
  value: string;
  label: string;
  icon: LucideIcon;
  /** What the dot on the tab means, when it has one. */
  dot?: string | false;
  content: ReactNode;
};

export function HomeTabs({
  tabs,
  value,
  onValueChange,
  empty,
}: {
  tabs: HomeTab[];
  value: string;
  onValueChange: (value: string) => void;
  /** What to say instead of the tabs' content when there are no courses. */
  empty?: string;
}) {
  const t = useTranslations("studentHome");
  return (
    <Tabs value={value} onValueChange={onValueChange} className="gap-0">
      <div className="overflow-x-auto border-b bg-card">
        <TabsList
          aria-label={t("summary")}
          className={cn(
            pageTabsListClassName,
            "mx-auto min-w-max max-w-6xl border-b-0 px-4 pt-2.5 md:px-10",
          )}
        >
          {tabs.map(({ value, label, icon: Icon, dot }) => (
            <TabsTrigger
              key={value}
              value={value}
              className={cn(pageTabClassName, "first:-ml-2")}
            >
              <Icon className="size-4" aria-hidden="true" />
              {label}
              {dot && (
                <>
                  <span
                    className="size-2 shrink-0 rounded-full bg-destructive"
                    aria-hidden="true"
                  />
                  <span className="sr-only">{dot}</span>
                </>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <div className="@container mx-auto w-full max-w-6xl px-4 pb-10 pt-6 md:px-10">
        {empty ? (
          <p className="text-muted-foreground">{empty}</p>
        ) : (
          tabs.map(({ value, content }) => (
            <TabsContent key={value} value={value}>
              {content}
            </TabsContent>
          ))
        )}
      </div>
    </Tabs>
  );
}
