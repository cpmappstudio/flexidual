import type { ReactNode, Ref } from "react";
import { Maximize2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function MetricCard({
  title,
  icon,
  action,
  children,
}: {
  title: string;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 gap-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{title}</h2>
        {action ??
          (icon && (
            <span
              aria-hidden="true"
              className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
            >
              {icon}
            </span>
          ))}
      </div>
      {children}
    </Card>
  );
}

export function DashboardCard({
  title,
  headingRef,
  actions,
  children,
}: {
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0">
      {/* Wraps instead of a fixed two-column grid so actions never squeeze the title. */}
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 px-3 sm:px-6">
        <h2
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className="text-lg font-semibold"
        >
          {title}
        </h2>
        {actions && (
          <CardAction className="flex flex-wrap items-center gap-2 self-center">
            {actions}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-5 px-3 sm:px-6">{children}</CardContent>
    </Card>
  );
}

/**
 * Opens a card's complete view in a dialog, leaving the card as it is. The
 * content mounts only while open, so its reads and paging start fresh each time.
 */
export function ExpandDialog({
  label,
  title,
  description,
  children,
}: {
  label: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const t = useTranslations("common");
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          title={label}
          className="cursor-pointer text-muted-foreground hover:bg-transparent hover:text-foreground dark:hover:bg-transparent"
        >
          <Maximize2 aria-hidden />
        </Button>
      </DialogTrigger>
      <DialogContent
        closeLabel={t("close")}
        className="flex max-h-[90dvh] flex-col sm:max-w-4xl"
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
