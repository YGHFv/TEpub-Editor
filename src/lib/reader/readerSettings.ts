/**
 * 阅读器设置：读写 localStorage、兼容旧版字段。
 *
 * 「原书」主题完全按书自己的样式显示（和 EPUB 编辑器预览一致），其余五个是阅读器
 * 原有的主题，用阅读器的字号、行距、字色盖掉书的正文排版。
 */
export type ThemePreset = "book" | "paper" | "eye" | "sepia" | "snow" | "dark";
export type BodyTextTone = "theme" | "deep" | "black";
export type ColumnLayout = "single" | "double";
export type ReaderPageMode = "paginated" | "scroll";

export interface ReaderSettings {
  columnLayout: ColumnLayout;
  pageMode: ReaderPageMode;
  /** 原书主题下的字号缩放，百分比 */
  bookFontScale: number;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  pageMarginH: number;
  pageMarginV: number;
  userFontFamily: string;
  useEpubFonts: boolean;
  bodyTextTone: BodyTextTone;
  bodyFontWeight: number;
  themePreset: ThemePreset;
  /** 用户亲手点过主题才算选择；旧版存的默认值不算 */
  themePresetExplicit: boolean;
  customBgImage: string;
  fullScreenNext: boolean;
  wheelTurnPage: boolean;
  arrowTurnPage: boolean;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  columnLayout: "single",
  pageMode: "paginated",
  bookFontScale: 100,
  fontSize: 19,
  lineHeight: 1.85,
  paragraphSpacing: 0.6,
  pageMarginH: 0.04,
  pageMarginV: 0.02,
  userFontFamily: "",
  useEpubFonts: true,
  bodyTextTone: "deep",
  bodyFontWeight: 500,
  themePreset: "book",
  themePresetExplicit: false,
  customBgImage: "",
  fullScreenNext: false,
  wheelTurnPage: true,
  arrowTurnPage: true,
};

const THEME_PRESETS: ThemePreset[] = [
  "book",
  "paper",
  "eye",
  "sepia",
  "snow",
  "dark",
];

export function parseReaderSettings(raw: string | null): ReaderSettings {
  const settings = { ...DEFAULT_READER_SETTINGS };
  if (!raw) return settings;
  let saved: Record<string, unknown>;
  try {
    saved = JSON.parse(raw);
  } catch {
    return settings;
  }
  if (!saved || typeof saved !== "object") return settings;

  for (const key of [
    "bookFontScale",
    "fontSize",
    "lineHeight",
    "paragraphSpacing",
    "pageMarginH",
    "pageMarginV",
  ] as const) {
    const value = saved[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      settings[key] = value;
    }
  }
  for (const key of [
    "useEpubFonts",
    "fullScreenNext",
    "wheelTurnPage",
    "arrowTurnPage",
  ] as const) {
    const value = saved[key];
    if (typeof value === "boolean") settings[key] = value;
  }
  for (const key of ["userFontFamily", "customBgImage"] as const) {
    const value = saved[key];
    if (typeof value === "string") settings[key] = value;
  }
  if (typeof saved.bodyFontWeight === "number") {
    settings.bodyFontWeight = Math.max(
      350,
      Math.min(700, saved.bodyFontWeight),
    );
  }
  if (saved.pageMode === "paginated" || saved.pageMode === "scroll") {
    settings.pageMode = saved.pageMode;
  }
  if (saved.columnLayout === "single" || saved.columnLayout === "double") {
    settings.columnLayout = saved.columnLayout;
  } else if (saved.readMode === "landscape") {
    // 旧版只有 readMode
    settings.columnLayout = "double";
  }
  if (
    saved.bodyTextTone === "theme" ||
    saved.bodyTextTone === "deep" ||
    saved.bodyTextTone === "black"
  ) {
    settings.bodyTextTone = saved.bodyTextTone;
  }
  // 没亲手选过的人一律回到原书主题：旧版存下的 paper/dark 只是当时的默认值
  if (
    saved.themePresetExplicit === true &&
    THEME_PRESETS.includes(saved.themePreset as ThemePreset)
  ) {
    settings.themePreset = saved.themePreset as ThemePreset;
    settings.themePresetExplicit = true;
  }
  return settings;
}

const THEME_TEXT: Record<Exclude<ThemePreset, "book">, string> = {
  paper: "#443f37",
  eye: "#2f4633",
  sepia: "#5c4a32",
  snow: "#1f2937",
  dark: "#e4e3df",
};

const DEEP_TEXT: Record<Exclude<ThemePreset, "book">, string> = {
  paper: "#2f2a22",
  eye: "#1f3425",
  sepia: "#3f301f",
  snow: "#111827",
  dark: "#e8e8e8",
};

/**
 * 正文字色。书页在 iframe 里，读不到页面的 CSS 变量，只能传具体颜色。
 * 原书主题配自定义背景图时没有自己的色板，按纸张算。
 */
export function bodyTextColor(preset: ThemePreset, tone: BodyTextTone): string {
  const theme = preset === "book" ? "paper" : preset;
  if (tone === "theme") return THEME_TEXT[theme];
  if (tone === "black") return theme === "dark" ? "#ffffff" : "#111111";
  return DEEP_TEXT[theme];
}
