import { expect, test, type Locator, type Page } from "@playwright/test";

const THEMES = ["dark", "light", "high-contrast"] as const;
const DENSITIES = ["compact", "comfortable"] as const;

interface FocusMetrics {
  tagName: string;
  outlineStyle: string;
  outlineWidth: string;
  outlineOffset: string;
  outlineColor: string;
  matchesFocusVisible: boolean;
  contrastAgainstBackground: number;
  contrastAgainstCard: number;
  clippedByOverflowAncestor: boolean;
}

async function tabToLocator(page: Page, target: Locator, maxTabs = 30): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    document.body.focus();
  });

  const handle = await target.elementHandle();
  expect(handle, "target element should exist in DOM").not.toBeNull();

  for (let i = 0; i < maxTabs; i += 1) {
    await page.keyboard.press("Tab");
    const isFocused = await target.evaluate((el) => document.activeElement === el);
    if (isFocused) {
      return;
    }
  }

  throw new Error(`Could not reach target element via Tab within ${maxTabs} presses`);
}

async function readFocusMetrics(target: Locator): Promise<FocusMetrics> {
  return target.evaluate((el) => {
    const style = window.getComputedStyle(el);

    const toRgb = (cssColor: string): [number, number, number] => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) return [0, 0, 0];
      ctx.fillStyle = "#000000";
      ctx.fillStyle = cssColor;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const channels = [r, g, b].map((channel) => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
    };

    const contrastRatio = (c1: string, c2: string): number => {
      const l1 = relativeLuminance(toRgb(c1));
      const l2 = relativeLuminance(toRgb(c2));
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return (lighter + 0.05) / (darker + 0.05);
    };

    const rootStyle = window.getComputedStyle(document.documentElement);
    const backgroundVar = rootStyle.getPropertyValue("--background").trim();
    const cardVar = rootStyle.getPropertyValue("--card").trim();

    const outlineWidthPx = Number.parseFloat(style.outlineWidth) || 0;
    const outlineOffsetPx = Number.parseFloat(style.outlineOffset) || 0;
    const extraOutset = Math.max(0, outlineWidthPx + outlineOffsetPx);
    const rect = el.getBoundingClientRect();

    let clippedByOverflowAncestor = false;
    let parent = el.parentElement;
    while (parent && parent !== document.documentElement) {
      const pStyle = window.getComputedStyle(parent);
      const clipsX = pStyle.overflowX === "hidden" || pStyle.overflowX === "clip";
      const clipsY = pStyle.overflowY === "hidden" || pStyle.overflowY === "clip";
      if (clipsX || clipsY) {
        const pRect = parent.getBoundingClientRect();
        if (
          (clipsX &&
            (rect.left - extraOutset < pRect.left - 0.5 ||
              rect.right + extraOutset > pRect.right + 0.5)) ||
          (clipsY &&
            (rect.top - extraOutset < pRect.top - 0.5 ||
              rect.bottom + extraOutset > pRect.bottom + 0.5))
        ) {
          clippedByOverflowAncestor = true;
          break;
        }
      }
      parent = parent.parentElement;
    }

    return {
      tagName: el.tagName,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      outlineColor: style.outlineColor,
      matchesFocusVisible: el.matches(":focus-visible"),
      contrastAgainstBackground: contrastRatio(style.outlineColor, backgroundVar),
      contrastAgainstCard: contrastRatio(style.outlineColor, cardVar),
      clippedByOverflowAncestor,
    };
  });
}

async function expectVisibleFocusOutline(control: Locator): Promise<void> {
  await expect
    .poll(
      async () => {
        const metrics = await readFocusMetrics(control);
        return (
          metrics.matchesFocusVisible &&
          metrics.outlineStyle === "solid" &&
          metrics.outlineWidth === "2px" &&
          metrics.outlineOffset === "2px" &&
          metrics.contrastAgainstBackground >= 3 &&
          metrics.contrastAgainstCard >= 3 &&
          !metrics.clippedByOverflowAncestor
        );
      },
      { timeout: 3000 },
    )
    .toBe(true);
}

async function collectEnabledAuthControls(page: Page): Promise<Locator[]> {
  const backButton = page.getByRole("link", { name: /back to kide/i });
  const emailInput = page.getByLabel("Work email");
  const passwordInput = page.getByLabel("Password");
  const submitButton = page.locator('form button[type="submit"]');

  await expect(backButton).toBeVisible();
  await expect(emailInput).toBeVisible();

  // Wait for auth readiness check to settle (either inputs enable or unconfigured alert renders).
  await Promise.race([
    emailInput.waitFor({ state: "visible" }).then(() =>
      expect
        .poll(() => emailInput.isEnabled(), { timeout: 2500 })
        .toBe(true)
        .catch(() => undefined),
    ),
    page
      .getByRole("alert")
      .waitFor({ state: "visible", timeout: 2500 })
      .catch(() => undefined),
  ]);

  const controls: Locator[] = [backButton];
  if (await emailInput.isEnabled()) {
    controls.push(emailInput, passwordInput);
  }
  if (await submitButton.isEnabled()) {
    controls.push(submitButton);
  }
  return controls;
}

test.describe("keyboard focus visibility across themes, densities, and forced-colors", () => {
  for (const theme of THEMES) {
    test(`primary buttons and form inputs show 2px offset outline with >= 3:1 contrast in ${theme} theme`, async ({
      page,
    }) => {
      await page.goto("/");
      await page.evaluate((t) => {
        document.documentElement.dataset["theme"] = t;
      }, theme);

      for (const density of DENSITIES) {
        await page.evaluate((d) => {
          document.documentElement.dataset["density"] = d;
        }, density);

        const signInButton = page.getByRole("link", { name: /^sign in$/i });
        const primaryCta = page.getByRole("link", { name: /start engineering/i });
        const heroPrimaryCta = page.getByRole("link", { name: /open your workspace/i });
        const createAccountButton = page.getByRole("link", { name: /create account/i });

        for (const button of [signInButton, primaryCta, heroPrimaryCta, createAccountButton]) {
          await expect(button).toBeVisible();
          await tabToLocator(page, button);
          await expectVisibleFocusOutline(button);
        }
      }

      await page.goto("/auth");
      await page.evaluate((t) => {
        document.documentElement.dataset["theme"] = t;
      }, theme);

      const authControls = await collectEnabledAuthControls(page);

      for (const density of DENSITIES) {
        await page.evaluate((d) => {
          document.documentElement.dataset["density"] = d;
        }, density);

        for (const control of authControls) {
          await tabToLocator(page, control);
          await expectVisibleFocusOutline(control);
        }
      }
    });
  }

  test("forced-colors: active preserves a visible 2px system-color focus outline", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });

    await page.goto("/");
    const primaryCta = page.getByRole("link", { name: /start engineering/i });
    await expect(primaryCta).toBeVisible();
    await tabToLocator(page, primaryCta);

    const ctaMetrics = await readFocusMetrics(primaryCta);
    expect(ctaMetrics.matchesFocusVisible).toBe(true);
    expect(ctaMetrics.outlineStyle).toBe("solid");
    expect(ctaMetrics.outlineWidth).toBe("2px");
    expect(ctaMetrics.outlineColor).not.toBe("rgba(0, 0, 0, 0)");

    await page.goto("/auth");
    const authControls = await collectEnabledAuthControls(page);

    for (const control of authControls) {
      await tabToLocator(page, control);
      const metrics = await readFocusMetrics(control);
      expect(metrics.matchesFocusVisible).toBe(true);
      expect(metrics.outlineStyle).toBe("solid");
      expect(metrics.outlineWidth).toBe("2px");
      expect(metrics.outlineColor).not.toBe("rgba(0, 0, 0, 0)");
    }
  });

  test("pointer click hides button focus outline while keyboard Tab shows it", async ({ page }) => {
    await page.goto("/");
    const primaryCta = page.getByRole("link", { name: /start engineering/i });
    await expect(primaryCta).toBeVisible();

    await primaryCta.evaluate((el) => {
      el.addEventListener("click", (event) => event.preventDefault(), { once: true });
    });

    await primaryCta.click();
    const afterClick = await readFocusMetrics(primaryCta);
    expect(afterClick.matchesFocusVisible).toBe(false);
    expect(afterClick.outlineStyle).toBe("none");

    await tabToLocator(page, primaryCta);
    await expectVisibleFocusOutline(primaryCta);
  });
});
