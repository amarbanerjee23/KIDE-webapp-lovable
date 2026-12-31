import { describe, expect, it, vi } from "vitest";
import type { Monaco } from "@monaco-editor/react";
import { registerKideLanguages, resolveMonacoTheme } from "./monaco-languages";

describe("monaco-languages theme parity", () => {
  it("maps html[data-theme] values to the three KIDE Monaco themes", () => {
    expect(resolveMonacoTheme("dark")).toBe("kide-dark");
    expect(resolveMonacoTheme("light")).toBe("kide-light");
    expect(resolveMonacoTheme("high-contrast")).toBe("kide-high-contrast");
    expect(resolveMonacoTheme(undefined)).toBe("kide-dark");
    expect(resolveMonacoTheme("unknown")).toBe("kide-dark");
  });

  it("registers kide-dark, kide-light, and kide-high-contrast with semantic token rules", () => {
    const defineTheme = vi.fn();
    const setMonarchTokensProvider = vi.fn();
    const mockMonaco = {
      languages: {
        register: vi.fn(),
        setMonarchTokensProvider,
        setLanguageConfiguration: vi.fn(),
        registerCompletionItemProvider: vi.fn(),
        registerHoverProvider: vi.fn(),
        registerDefinitionProvider: vi.fn(),
        registerReferenceProvider: vi.fn(),
      },
      editor: {
        defineTheme,
      },
    } as unknown as Monaco;

    registerKideLanguages(mockMonaco, () => null);

    expect(defineTheme).toHaveBeenCalledTimes(3);
    const themes = new Map(
      defineTheme.mock.calls.map(([name, def]) => [
        name as string,
        def as { base: string; rules: { token: string; foreground?: string }[] },
      ]),
    );

    expect(themes.get("kide-dark")?.base).toBe("vs-dark");
    expect(themes.get("kide-light")?.base).toBe("vs");
    expect(themes.get("kide-high-contrast")?.base).toBe("hc-black");

    for (const themeName of ["kide-dark", "kide-light", "kide-high-contrast"]) {
      const ruleTokens = new Set(themes.get(themeName)?.rules.map((r) => r.token));
      expect(ruleTokens.has("keyword.capability")).toBe(true);
      expect(ruleTokens.has("keyword.activity")).toBe(true);
      expect(ruleTokens.has("keyword.data")).toBe(true);
      expect(ruleTokens.has("keyword.structure")).toBe(true);
    }

    expect(setMonarchTokensProvider).toHaveBeenCalledTimes(5);
  });
});
