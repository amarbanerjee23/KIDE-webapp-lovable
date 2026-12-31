import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

interface OklchColor {
  l: number;
  c: number;
  h: number;
}

const STYLES_CSS = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf-8");

function extractCssBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`, "m"));
  if (!match?.[1]) {
    throw new Error(`CSS block not found for selector: ${selector}`);
  }
  return match[1];
}

function parseOklchTokens(block: string): Record<string, OklchColor> {
  const tokens: Record<string, OklchColor> = {};
  const tokenRegex = /(--[a-z0-9-]+)\s*:\s*oklch\(\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\)\s*;/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(block)) !== null) {
    const [, name, l, c, h] = match;
    if (!name || !l || !c || !h) continue;
    tokens[name] = {
      l: Number(l),
      c: Number(c),
      h: Number(h),
    };
  }
  return tokens;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function oklchToRelativeLuminance({ l, c, h }: OklchColor): number {
  const hRad = (h * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  const lPrime = l + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = l - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = l - 0.0894841775 * a - 1.291485548 * b;

  const lmsL = lPrime * lPrime * lPrime;
  const lmsM = mPrime * mPrime * mPrime;
  const lmsS = sPrime * sPrime * sPrime;

  const r = clamp01(4.0767416621 * lmsL - 3.3077115913 * lmsM + 0.2309699292 * lmsS);
  const g = clamp01(-1.2684380046 * lmsL + 2.6097574011 * lmsM - 0.3413193965 * lmsS);
  const bRgb = clamp01(-0.0041960863 * lmsL - 0.7034186147 * lmsM + 1.707614701 * lmsS);

  return 0.2126 * r + 0.7152 * g + 0.0722 * bRgb;
}

function contrastRatio(first: OklchColor, second: OklchColor): number {
  const lum1 = oklchToRelativeLuminance(first);
  const lum2 = oklchToRelativeLuminance(second);
  const lighter = Math.max(lum1, lum2);
  const darker = Math.min(lum1, lum2);
  return (lighter + 0.05) / (darker + 0.05);
}

const THEMES = [
  {
    name: "dark (:root)",
    selector: ":root",
    textMin: 4.5,
    nonTextMin: 3.0,
  },
  {
    name: "light",
    selector: 'html[data-theme="light"]',
    textMin: 4.5,
    nonTextMin: 3.0,
  },
  {
    name: "high-contrast",
    selector: 'html[data-theme="high-contrast"]',
    textMin: 7.0,
    nonTextMin: 7.0,
  },
] as const;

const TEXT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["--foreground", "--background"],
  ["--card-foreground", "--card"],
  ["--popover-foreground", "--popover"],
  ["--secondary-foreground", "--secondary"],
  ["--muted-foreground", "--background"],
  ["--muted-foreground", "--card"],
  ["--muted-foreground", "--muted"],
  ["--muted-foreground", "--code-surface"],
  ["--primary-foreground", "--primary"],
  ["--accent-foreground", "--accent"],
  ["--destructive-foreground", "--destructive"],
  ["--capability-foreground", "--capability"],
  ["--success-foreground", "--success"],
  ["--warning-foreground", "--warning"],
  ["--primary", "--background"],
  ["--primary", "--card"],
  ["--destructive", "--background"],
  ["--destructive", "--card"],
  ["--capability", "--background"],
  ["--capability", "--card"],
  ["--success", "--background"],
  ["--success", "--card"],
  ["--warning", "--background"],
  ["--warning", "--card"],
  ["--code-foreground", "--code-surface"],
  ["--sidebar-foreground", "--sidebar"],
  ["--sidebar-primary", "--sidebar"],
  ["--sidebar-primary-foreground", "--sidebar-primary"],
  ["--sidebar-accent-foreground", "--sidebar-accent"],
];

const NON_TEXT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["--border", "--background"],
  ["--border", "--card"],
  ["--input", "--background"],
  ["--input", "--card"],
  ["--ring", "--background"],
  ["--ring", "--card"],
  ["--sidebar-border", "--sidebar"],
  ["--sidebar-ring", "--sidebar"],
  ["--code-border", "--code-surface"],
  ["--code-border", "--card"],
];

describe("theme token WCAG 2.2 contrast compliance", () => {
  it("registers all new semantic tokens in @theme inline", () => {
    const themeBlock = extractCssBlock(STYLES_CSS, "@theme inline");
    const requiredMappings = [
      "--color-success: var(--success);",
      "--color-success-foreground: var(--success-foreground);",
      "--color-warning-foreground: var(--warning-foreground);",
      "--color-code-surface: var(--code-surface);",
      "--color-code-foreground: var(--code-foreground);",
      "--color-code-border: var(--code-border);",
    ];

    for (const mapping of requiredMappings) {
      expect(themeBlock).toContain(mapping);
    }
  });

  it("removes conflicting .dark theme overrides so :root is the single dark token source", () => {
    expect(STYLES_CSS).not.toMatch(/^\.dark\s*\{/m);
  });

  for (const theme of THEMES) {
    describe(theme.name, () => {
      const tokens = parseOklchTokens(extractCssBlock(STYLES_CSS, theme.selector));

      it(`meets >= ${theme.textMin}:1 contrast for all semantic text token pairs`, () => {
        for (const [fg, bg] of TEXT_PAIRS) {
          const fgColor = tokens[fg];
          const bgColor = tokens[bg];
          expect(fgColor, `Missing token ${fg} in ${theme.name}`).toBeDefined();
          expect(bgColor, `Missing token ${bg} in ${theme.name}`).toBeDefined();
          if (!fgColor || !bgColor) continue;
          const ratio = contrastRatio(fgColor, bgColor);
          expect(
            ratio,
            `${theme.name}: ${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 is below ${theme.textMin}:1`,
          ).toBeGreaterThanOrEqual(theme.textMin);
        }
      });

      it(`meets >= ${theme.nonTextMin}:1 contrast for all border, input, and focus ring tokens`, () => {
        for (const [uiToken, surface] of NON_TEXT_PAIRS) {
          const uiColor = tokens[uiToken];
          const surfaceColor = tokens[surface];
          expect(uiColor, `Missing token ${uiToken} in ${theme.name}`).toBeDefined();
          expect(surfaceColor, `Missing token ${surface} in ${theme.name}`).toBeDefined();
          if (!uiColor || !surfaceColor) continue;
          const ratio = contrastRatio(uiColor, surfaceColor);
          expect(
            ratio,
            `${theme.name}: ${uiToken} on ${surface} contrast ${ratio.toFixed(2)}:1 is below ${theme.nonTextMin}:1`,
          ).toBeGreaterThanOrEqual(theme.nonTextMin);
        }
      });
    });
  }
});
