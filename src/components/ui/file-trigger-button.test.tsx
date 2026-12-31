import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FileTriggerButton } from "./file-trigger-button";

describe("FileTriggerButton", () => {
  it("renders a native type=button alongside an sr-only, non-tabbable file input", () => {
    const html = renderToStaticMarkup(
      <FileTriggerButton size="sm" variant="secondary" accept="application/json">
        Import model set
      </FileTriggerButton>,
    );

    expect(html).toMatch(/<button [^>]*type="button"/);
    expect(html).toContain("Import model set");
    expect(html).toContain("focus-visible:ring-1");
    expect(html).toContain('<input type="file"');
    expect(html).toContain('accept="application/json"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="sr-only"');
    expect(html).not.toContain('class="hidden"');
  });

  it("propagates disabled state to both the button and hidden file input", () => {
    const html = renderToStaticMarkup(
      <FileTriggerButton disabled accept="application/json">
        Import model set
      </FileTriggerButton>,
    );

    const disabledMatches = html.match(/disabled=""/g) ?? [];
    expect(disabledMatches).toHaveLength(2);
  });
});
