import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FormField } from "./form-field";
import { Input } from "./input";

describe("FormField", () => {
  it("associates an explicit label htmlFor with a generated control id", () => {
    const html = renderToStaticMarkup(
      <FormField label="Review title" hideLabel>
        {(field) => <Input {...field} placeholder="What should be reviewed?" />}
      </FormField>,
    );

    const forMatch = html.match(/for="([^"]+)"/);
    const idMatch = html.match(/<input[^>]*id="([^"]+)"/);
    expect(forMatch?.[1]).toBeTruthy();
    expect(idMatch?.[1]).toBe(forMatch?.[1]);
    expect(html).toContain("sr-only");
    expect(html).toContain("Review title");
  });

  it("supports custom id, derived labelId, aria-invalid, and aria-describedby error wiring", () => {
    const html = renderToStaticMarkup(
      <FormField
        id="work-email"
        label="Work email"
        description="Use your organization address."
        error="Invalid credentials."
      >
        {(field, meta) => (
          <Input {...field} data-label-id={meta.labelId} placeholder="engineer@company.com" />
        )}
      </FormField>,
    );

    expect(html).toContain('for="work-email"');
    expect(html).toContain('id="work-email-label"');
    expect(html).toContain('data-label-id="work-email-label"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="work-email-description work-email-error"');
    expect(html).toContain('id="work-email-description"');
    expect(html).toContain('id="work-email-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("Invalid credentials.");
  });

  it("clones a direct React element child with control accessibility props", () => {
    const html = renderToStaticMarkup(
      <FormField id="direct-input" label="Direct field" invalid describedBy="external-error">
        <Input type="text" />
      </FormField>,
    );

    expect(html).toContain('for="direct-input"');
    expect(html).toContain('id="direct-input"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="external-error"');
  });
});
