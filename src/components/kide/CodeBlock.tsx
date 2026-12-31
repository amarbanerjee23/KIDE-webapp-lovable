import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

export type CodeBlockProps = ComponentPropsWithoutRef<"pre">;

/**
 * Theme-aware code surface that maintains WCAG 2.2 AA contrast across dark,
 * light, and high-contrast themes and supports keyboard scrolling.
 */
export function CodeBlock({
  className,
  tabIndex = 0,
  role,
  "aria-label": ariaLabel,
  children,
  ...props
}: CodeBlockProps) {
  return (
    <pre
      tabIndex={tabIndex}
      role={role ?? (ariaLabel ? "region" : undefined)}
      aria-label={ariaLabel}
      className={cn(
        "overflow-auto rounded-md border border-code-border bg-code-surface p-3 font-mono text-[11px] leading-relaxed text-code-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    >
      {children}
    </pre>
  );
}
