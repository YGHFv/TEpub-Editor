// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyAppearance,
  applyTheme,
  DEFAULT_APP_SETTINGS,
  isPreviewScrollbarEnabled,
  loadAppSettings,
  normalizeAppSettings,
  resolveUiTheme,
  saveAppSettings,
  THEME_RESOLVED_EVENT,
  usesMultiWindow,
} from "./appSettings";

afterEach(() => {
  applyAppearance("system", "warm");
  document.documentElement.removeAttribute("data-palette");
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-theme-preference");
  document.documentElement.removeAttribute("style");
  document.querySelector('meta[name="theme-color"]')?.remove();
});

describe("app settings persistence", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  it("normalizes, persists and reloads user-facing settings", () => {
    const initial = loadAppSettings();
    const saved = saveAppSettings({
      ...initial,
      uiTheme: "dark",
      uiPalette: "classic",
      uiLanguage: "zh-TW",
      closeToolboxOnToolOpen: false,
      txtEditorCloseAction: "exit",
    });
    const loaded = loadAppSettings();
    expect(loaded.uiTheme).toBe("dark");
    expect(loaded.uiPalette).toBe("classic");
    expect(loaded.uiLanguage).toBe("zh-TW");
    expect(loaded.closeToolboxOnToolOpen).toBe(false);
    expect(loaded.txtEditorCloseAction).toBe("exit");
    expect(saved.aiProviders).toEqual(loaded.aiProviders);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.palette).toBe("classic");
  });
});

describe("interface palette", () => {
  it("defaults missing and invalid stored palettes to warm", () => {
    expect(DEFAULT_APP_SETTINGS.uiPalette).toBe("warm");
    for (const uiPalette of [undefined, null, "blue", "dark", 1]) {
      expect(normalizeAppSettings({ uiPalette }).uiPalette).toBe("warm");
    }
    // 历史 uiTheme 别名不能误当成新 uiPalette。
    expect(normalizeAppSettings({ uiTheme: "classic" })).toMatchObject({
      uiTheme: "light",
      uiPalette: "warm",
    });
  });

  it.each([
    ["light", "warm", "#f4f2ef"],
    ["dark", "warm", "#1b1a18"],
    ["light", "classic", "#eef4f8"],
    ["dark", "classic", "#191e26"],
  ] as const)(
    "applies %s / %s to the document and browser chrome",
    (theme, palette, color) => {
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.append(meta);
      document.documentElement.style.background = "red";

      applyAppearance(theme, palette);

      expect(document.documentElement.dataset.theme).toBe(theme);
      expect(document.documentElement.dataset.palette).toBe(palette);
      expect(document.documentElement.style.colorScheme).toBe(theme);
      expect(document.documentElement.style.background).toBe("");
      expect(meta.content).toBe(color);
    },
  );

  it("announces palette-only changes once and keeps the palette in applyTheme", () => {
    applyAppearance("light", "warm");
    const listener = vi.fn();
    window.addEventListener(THEME_RESOLVED_EVENT, listener);
    try {
      applyAppearance("light", "classic");
      applyAppearance("light", "classic");
      expect(listener).toHaveBeenCalledTimes(1);
      expect((listener.mock.calls[0][0] as CustomEvent).detail).toBe("light");

      applyTheme("dark");
      expect(document.documentElement.dataset.palette).toBe("classic");
      expect(document.documentElement.dataset.theme).toBe("dark");
    } finally {
      window.removeEventListener(THEME_RESOLVED_EVENT, listener);
    }
  });
});

describe("interface language setting", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("defaults to automatic browser detection", () => {
    expect(DEFAULT_APP_SETTINGS.uiLanguage).toBe("auto");
    expect(normalizeAppSettings({}).uiLanguage).toBe("auto");
  });

  it("keeps a supported explicit language and rejects invalid values", () => {
    expect(normalizeAppSettings({ uiLanguage: "en" }).uiLanguage).toBe("en");
    expect(normalizeAppSettings({ uiLanguage: "zh-TW" }).uiLanguage).toBe(
      "zh-TW",
    );
    expect(normalizeAppSettings({ uiLanguage: "fr" }).uiLanguage).toBe("auto");
  });
});

describe("preview scrollbar setting", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("defaults to hidden", () => {
    expect(DEFAULT_APP_SETTINGS.previewScrollbar).toBe(false);
    expect(normalizeAppSettings({}).previewScrollbar).toBe(false);
    expect(isPreviewScrollbarEnabled()).toBe(false);
  });

  it("keeps an explicit true after save and reload", () => {
    saveAppSettings({
      ...loadAppSettings(),
      previewScrollbar: true,
    });
    expect(loadAppSettings().previewScrollbar).toBe(true);
    expect(isPreviewScrollbarEnabled()).toBe(true);
  });

  it("falls back to false for non-boolean stored values", () => {
    expect(
      normalizeAppSettings({ previewScrollbar: "yes" }).previewScrollbar,
    ).toBe(false);
    expect(normalizeAppSettings({ previewScrollbar: 1 }).previewScrollbar).toBe(
      false,
    );
  });
});

describe("system theme preference", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-theme-preference");
  });

  function mockSystemDark(dark: boolean) {
    const media = {
      matches: dark,
      media: "(prefers-color-scheme: dark)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
    vi.spyOn(window, "matchMedia").mockReturnValue(media);
  }

  it("defaults to following the system", () => {
    expect(DEFAULT_APP_SETTINGS.uiTheme).toBe("system");
    expect(normalizeAppSettings({}).uiTheme).toBe("system");
  });

  it("resolves system into the current effective theme", () => {
    mockSystemDark(true);
    expect(resolveUiTheme("system")).toBe("dark");

    mockSystemDark(false);
    expect(resolveUiTheme("system")).toBe("light");
  });

  it("keeps an explicit light or dark preference regardless of the system", () => {
    mockSystemDark(true);
    expect(resolveUiTheme("light")).toBe("light");
    expect(resolveUiTheme("dark")).toBe("dark");

    applyTheme("system");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.themePreference).toBe("system");
  });

  it("announces a resolved theme change for previews and readers", () => {
    mockSystemDark(true);
    document.documentElement.dataset.theme = "light";
    const listener = vi.fn();
    window.addEventListener(THEME_RESOLVED_EVENT, listener);

    applyTheme("system");

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toBe("dark");
    window.removeEventListener(THEME_RESOLVED_EVENT, listener);
  });
});

describe("multi-window secondary pages setting", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("defaults to same-window tab mode", () => {
    expect(DEFAULT_APP_SETTINGS.secondaryWindows).toBe(false);
    expect(normalizeAppSettings({}).secondaryWindows).toBe(false);
    expect(usesMultiWindow()).toBe(false);
  });

  it("keeps an explicit true after save and reload", () => {
    saveAppSettings({ ...loadAppSettings(), secondaryWindows: true });
    expect(loadAppSettings().secondaryWindows).toBe(true);
    expect(usesMultiWindow()).toBe(true);
  });
});
