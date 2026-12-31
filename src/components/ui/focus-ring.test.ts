import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), "utf8");
}

describe("shared native focus outline utility", () => {
  it("defines focus-ring, focus-ring-inset, and forced-colors rules in src/styles.css", () => {
    const css = readRepoFile("src/styles.css");

    expect(css).toMatch(/@utility\s+focus-ring\s*\{/);
    expect(css).toMatch(/outline:\s*2px\s+solid\s+var\(--ring\)/);
    expect(css).toMatch(/outline-offset:\s*2px/);

    expect(css).toMatch(/@utility\s+focus-ring-inset\s*\{/);
    expect(css).toMatch(/outline-offset:\s*-2px/);

    // focus-ring-inset must come after focus-ring so it wins cascade order when composed
    expect(css.indexOf("@utility focus-ring-inset")).toBeGreaterThan(
      css.indexOf("@utility focus-ring {"),
    );

    expect(css).toMatch(/@media\s*\(forced-colors:\s*active\)/);
    expect(css).toMatch(/outline:\s*2px\s+solid\s+(?:Highlight|CanvasText)/);
  });

  it("migrates shared UI primitives from outline-none + box-shadow ring to focus-ring", () => {
    const focusRingFiles = [
      "src/components/ui/button.tsx",
      "src/components/ui/input.tsx",
      "src/components/ui/select.tsx",
      "src/components/ui/textarea.tsx",
      "src/components/ui/checkbox.tsx",
      "src/components/ui/radio-group.tsx",
      "src/components/ui/switch.tsx",
      "src/components/ui/toggle.tsx",
      "src/components/ui/slider.tsx",
      "src/components/ui/tabs.tsx",
      "src/components/ui/dialog.tsx",
      "src/components/ui/sheet.tsx",
      "src/components/ui/badge.tsx",
      "src/components/ui/resizable.tsx",
    ];

    for (const file of focusRingFiles) {
      const source = readRepoFile(file);
      expect(source, `${file} should use focus-ring`).toContain("focus-ring");
      expect(source, `${file} should not combine outline-none with ring-ring`).not.toMatch(
        /outline-none[^"\n]*ring-ring/,
      );
      expect(source, `${file} should not use focus:ring-1 or focus:ring-2`).not.toMatch(
        /\bfocus:ring-[12]\b/,
      );
    }

    const sidebarSource = readRepoFile("src/components/ui/sidebar.tsx");
    expect(sidebarSource).toContain("focus-ring-inset");
    expect(sidebarSource).not.toMatch(/outline-none[^"\n]*ring-sidebar-ring/);
    expect(sidebarSource).not.toContain("focus-visible:ring-sidebar-ring");
  });
});
