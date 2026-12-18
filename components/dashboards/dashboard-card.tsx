import type { ReactNode, Ref } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

// An expanded card takes the whole row; its grid reacts through data-expanded.
const expandedClass = (expanded?: boolean) => expanded && "col-span-full";

export function MetricCard({
  title,
  icon,
  action,
  expanded,
  children,
}: {
  title: string;
  icon?: ReactNode;
  action?: ReactNode;
  expanded?: boolean;
  children: ReactNode;
}) {
  return (
    <Card
      data-expanded={expanded}
      className={cn("min-w-0 gap-3 p-4", expandedClass(expanded))}
    >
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
  expanded,
  children,
}: {
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  actions?: ReactNode;
  expanded?: boolean;
  children: ReactNode;
}) {
  return (
    <Card
      data-expanded={expanded}
      className={cn("min-w-0", expandedClass(expanded))}
    >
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

/** Disclosure for an in-place expanded view; the label names what it reveals. */
export function ExpandToggle({
  label,
  expanded,
  onExpandedChange,
}: {
  label: string;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const Icon = expanded ? Minimize2 : Maximize2;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      className="cursor-pointer text-muted-foreground hover:bg-transparent hover:text-foreground dark:hover:bg-transparent"
      onClick={() => onExpandedChange(!expanded)}
    >
      <Icon aria-hidden />
    </Button>
  );
}
