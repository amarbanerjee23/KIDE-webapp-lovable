import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { CircleAlert, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEngineeringWorkspaceReadiness } from "@/lib/kide/workspace-readiness";
import { requestWorkspaceReload } from "@/lib/kide/workspace-reload";

export function EngineeringWorkspaceGuard({ children }: { children: ReactNode }) {
  const readiness = useEngineeringWorkspaceReadiness();

  if (readiness.status === "ready") return <>{children}</>;

  if (readiness.status === "no-project") {
    return (
      <section className="mx-auto my-auto w-full max-w-xl rounded-xl border border-dashed border-border bg-card p-8 text-center">
        <h2 className="text-base font-semibold">Choose a project first</h2>
        <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-muted-foreground">
          This engineering view only uses the active project's saved workspace. KIDE will not
          substitute example or empty data when no project is selected.
        </p>
        <Button asChild className="mt-5" size="sm">
          <Link to="/projects">Choose project</Link>
        </Button>
      </section>
    );
  }

  if (readiness.status === "load-error") {
    return (
      <section
        aria-labelledby="workspace-load-error-heading"
        className="mx-auto my-auto flex w-full max-w-xl flex-col items-center rounded-xl border border-destructive/35 bg-destructive/5 p-8 text-center"
      >
        <div className="mb-4 flex size-10 items-center justify-center rounded-full bg-destructive/15 text-destructive">
          <CircleAlert className="size-5" aria-hidden="true" />
        </div>
        <h2 id="workspace-load-error-heading" className="text-base font-semibold">
          Project workspace could not be loaded
        </h2>
        <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-muted-foreground">
          {readiness.message ??
            "KIDE could not load the saved working copy, so this view is not showing derived engineering results."}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button size="sm" onClick={requestWorkspaceReload}>
            Retry loading
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/projects">Choose another project</Link>
          </Button>
        </div>
      </section>
    );
  }

  if (readiness.status === "offline") {
    return (
      <section
        aria-labelledby="workspace-offline-heading"
        className="mx-auto my-auto flex w-full max-w-xl flex-col items-center rounded-xl border border-warning/40 bg-warning/5 p-8 text-center"
      >
        <div className="mb-4 flex size-10 items-center justify-center rounded-full bg-warning/15 text-warning">
          <WifiOff className="size-5" aria-hidden="true" />
        </div>
        <h2 id="workspace-offline-heading" className="text-base font-semibold">
          Project workspace is unavailable offline
        </h2>
        <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-muted-foreground">
          {readiness.message ??
            "Reconnect to load this project. KIDE will retry automatically when connectivity returns."}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button size="sm" onClick={requestWorkspaceReload}>
            Retry loading
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/projects">Choose another project</Link>
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto my-auto w-full max-w-xl rounded-xl border border-border bg-card p-8 text-center">
      <h2 className="text-base font-semibold">Loading project workspace…</h2>
      <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-muted-foreground">
        KIDE is loading the saved working copy before calculating engineering results.
      </p>
    </section>
  );
}
