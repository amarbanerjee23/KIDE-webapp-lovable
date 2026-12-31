import { QueryClient, useQuery } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  applyUiPreferences,
  DEFAULT_UI_PREFERENCES,
  loadCachedUiPreferences,
  normalizeUiPreferences,
  UI_PREFERENCES_STALE_TIME_MS,
  uiPreferencesQueryKey,
  type UiPreferences,
} from "@/lib/ui-preferences";

describe("UI preferences", () => {
  it("normalizes supported theme and density values", () => {
    expect(normalizeUiPreferences({ theme: "light", density: "comfortable" })).toEqual({
      theme: "light",
      density: "comfortable",
    });
  });

  it("falls back instead of applying arbitrary values", () => {
    expect(normalizeUiPreferences({ theme: "neon", density: "microscopic" })).toEqual(
      DEFAULT_UI_PREFERENCES,
    );
  });

  it("applies preferences to the document root contract", () => {
    const root = { dataset: {} as DOMStringMap };
    applyUiPreferences({ theme: "high-contrast", density: "compact" }, root as HTMLElement);
    expect(root.dataset["theme"]).toBe("high-contrast");
    expect(root.dataset["density"]).toBe("compact");
  });

  it("caches preferences in QueryClient across navigations and supports immediate updates", async () => {
    const queryClient = new QueryClient();
    const fetcher = vi.fn(async () => ({ theme: "light", density: "comfortable" }));

    const first = await loadCachedUiPreferences(queryClient, "user-1", fetcher);
    const second = await loadCachedUiPreferences(queryClient, "user-1", fetcher);

    expect(first).toEqual({ theme: "light", density: "comfortable" });
    expect(second).toEqual({ theme: "light", density: "comfortable" });
    expect(fetcher).toHaveBeenCalledTimes(1);

    const updated: UiPreferences = { theme: "high-contrast", density: "compact" };
    queryClient.setQueryData(uiPreferencesQueryKey("user-1"), updated);

    const third = await loadCachedUiPreferences(queryClient, "user-1", fetcher);
    expect(third).toEqual(updated);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Different users do not share preference cache entries.
    const otherUser = await loadCachedUiPreferences(queryClient, "user-2", async () => ({
      theme: "dark",
      density: "compact",
    }));
    expect(otherUser).toEqual({ theme: "dark", density: "compact" });
  });

  it("falls back to default preferences if fetching fails", async () => {
    const queryClient = new QueryClient();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await loadCachedUiPreferences(queryClient, "user-err", async () => {
      throw new Error("db unavailable");
    });

    expect(result).toEqual(DEFAULT_UI_PREFERENCES);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it.each<UiPreferences>([
    { theme: "light", density: "comfortable" },
    { theme: "high-contrast", density: "compact" },
  ])("renders $theme / $density on <html> during initial SSR paint", async (saved) => {
    const queryClient = new QueryClient();
    const hydrated = await loadCachedUiPreferences(queryClient, "user-ssr", async () => saved);

    function TestShell() {
      const { data } = useQuery(
        {
          queryKey: uiPreferencesQueryKey("user-ssr"),
          queryFn: async () => hydrated,
          initialData: hydrated,
          enabled: false,
          staleTime: UI_PREFERENCES_STALE_TIME_MS,
        },
        queryClient,
      );
      const resolved = normalizeUiPreferences(data ?? hydrated);
      return createElement("html", {
        lang: "en",
        "data-theme": resolved.theme,
        "data-density": resolved.density,
      });
    }

    const html = renderToStaticMarkup(createElement(TestShell));
    expect(html).toContain(`data-theme="${saved.theme}"`);
    expect(html).toContain(`data-density="${saved.density}"`);
  });
});
