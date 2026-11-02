/**
 * 阅读器的版式计算：都是纯函数，页面只负责把结果写进 iframe。
 *
 * 分页靠书页文档自己的 CSS 多栏。列宽和列距取成「每屏正好走一个窗口宽度」：
 *   左边距 H + N 列 + 每列之间 2H + 右边距 H = 窗口宽 W
 * 翻页是把 body 向左移动整数个 spreadWidth，下一屏的文字起点和这一屏完全对齐。
 * 不用 scrollLeft：滚动范围不含末尾右边距，最后一屏差一个 H 滚不到位，书页整体
 * 偏右；书的整页背景图也会跟着滚走，第二屏就没有背景了。
 */
export type PageMode = "paginated" | "scroll";

/** 状态栏文字压在页面上下边距里，边距不能比它还小 */
export const MIN_VERTICAL_MARGIN = 32;
const MIN_HORIZONTAL_MARGIN = 16;

export interface PageLayout {
  width: number;
  height: number;
  marginH: number;
  marginV: number;
  columnWidth: number;
  columnGap: number;
  columns: number;
  /** 每翻一屏移动的距离。双列且窗口宽为奇数时比 width 小 1px */
  spreadWidth: number;
}

export function computePageLayout(options: {
  width: number;
  height: number;
  marginRatioH: number;
  marginRatioV: number;
  twoColumns: boolean;
}): PageLayout {
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  const columns = options.twoColumns ? 2 : 1;
  const marginH = Math.max(
    MIN_HORIZONTAL_MARGIN,
    Math.round(width * options.marginRatioH),
  );
  const marginV = Math.max(
    MIN_VERTICAL_MARGIN,
    Math.round(height * options.marginRatioV),
  );
  const columnGap = marginH * 2;
  const columnWidth = Math.max(1, Math.floor(width / columns) - columnGap);
  return {
    width,
    height,
    marginH,
    marginV,
    columnGap,
    columnWidth,
    columns,
    spreadWidth: (columnWidth + columnGap) * columns,
  };
}

/** 章节总屏数。scrollWidth 不含末尾右边距，减 1 吸收亚像素取整 */
export function countSpreads(scrollWidth: number, layout: PageLayout): number {
  return Math.max(1, Math.ceil((scrollWidth - 1) / layout.spreadWidth));
}

export function clampSpread(spread: number, total: number): number {
  return Math.max(0, Math.min(Math.max(1, total) - 1, Math.round(spread)));
}

/** 章节内进度：换字号、换窗口后页数会变，按比例才能回到原来读到的位置 */
export function spreadFraction(spread: number, total: number): number {
  return total > 1 ? Math.min(1, Math.max(0, spread / total)) : 0;
}

export function spreadFromFraction(fraction: number, total: number): number {
  return clampSpread(Math.floor(fraction * total + 1e-6), total);
}

/** 只放「让书能分页」所必需的规则，书自己的排版一律不碰 */
export function paginatedLayoutCss(layout: PageLayout): string {
  const {
    width,
    height,
    marginH,
    marginV,
    columnWidth,
    columnGap,
    columns,
    spreadWidth,
  } = layout;
  return `
html {
  margin: 0 !important; padding: 0 !important;
  width: ${width}px !important; height: ${height}px !important;
  max-width: none !important; min-height: 0 !important;
  overflow: hidden !important; scrollbar-width: none !important;
}
body {
  position: relative !important;
  box-sizing: border-box !important; margin: 0 !important;
  width: ${spreadWidth}px !important; height: ${height}px !important;
  max-width: none !important; min-height: 0 !important;
  padding: ${marginV}px ${marginH}px !important;
  column-count: ${columns} !important; column-width: ${columnWidth}px !important;
  column-gap: ${columnGap}px !important; column-fill: auto !important;
  overflow: visible !important;
}
::-webkit-scrollbar { display: none !important; }
img, svg, video {
  max-width: 100% !important;
  max-height: calc(${height - marginV * 2}px / var(--rd-book-zoom, 1)) !important;
  object-fit: contain; break-inside: avoid;
}
body * {
  break-before: auto !important; page-break-before: auto !important;
  break-after: auto !important; page-break-after: auto !important;
}
aside[epub\\:type~="footnote"], aside[epub\\:type~="rearnote"] { display: none; }
html { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
`;
}

/** 滚动模式：高度交给内容，iframe 长到正文那么高，滚动发生在外层 */
export function scrollLayoutCss(layout: PageLayout): string {
  const { height, marginH, marginV } = layout;
  return `
html {
  margin: 0 !important; padding: 0 !important; height: auto !important;
  min-height: 0 !important; overflow: hidden !important; scrollbar-width: none !important;
}
body {
  box-sizing: border-box !important; margin: 0 !important; height: auto !important;
  min-height: 0 !important; max-width: none !important; overflow: visible !important;
  padding: ${marginV}px ${marginH}px !important;
}
::-webkit-scrollbar { display: none !important; }
img, svg, video {
  max-width: 100% !important;
  max-height: calc(${height - marginV * 2}px / var(--rd-book-zoom, 1)) !important;
  object-fit: contain;
}
aside[epub\\:type~="footnote"], aside[epub\\:type~="rearnote"] { display: none; }
html { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
`;
}

export interface ThemeTypography {
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  bodyColor: string;
  bodyWeight: number;
  userFont: string;
  useBookFonts: boolean;
}

const FALLBACK_SERIF = `"Source Han Serif SC", "Noto Serif SC", "Songti SC", "SimSun", serif`;

function cssFontName(name: string): string {
  return `"${name.replace(/["\\]/g, "")}"`;
}

/**
 * 阅读主题：盖掉书的底色和正文排版，用阅读器自己的设置。
 * 段落字色不加 !important，书用类名标的彩色字才留得住（见 neutralParagraphRules）。
 */
export function themeOverrideCss(typography: ThemeTypography): string {
  const {
    fontSize,
    lineHeight,
    paragraphSpacing,
    bodyColor,
    bodyWeight,
    userFont,
    useBookFonts,
  } = typography;
  const font = userFont
    ? cssFontName(userFont)
    : useBookFonts
      ? ""
      : FALLBACK_SERIF;
  return `
html, body { background-color: transparent !important; }
body {
  font-size: ${fontSize}px !important; line-height: ${lineHeight} !important;
  color: ${bodyColor} !important; font-weight: ${bodyWeight} !important;
}
body p {
  color: ${bodyColor}; line-height: ${lineHeight} !important;
  font-weight: ${bodyWeight} !important; margin-top: 0 !important;
  margin-bottom: ${paragraphSpacing}em !important;
}
${font ? `body, body * { font-family: ${font} !important; }` : ""}
`;
}

/**
 * 原书样式：只按比例缩放。书里写死 px 的字号改 font-size 缩不动，所以用 zoom；
 * 加在 body 的子元素上，不影响 body 上算好的分栏宽度。
 * 100% 时不写任何规则，保证和编辑器预览一模一样。
 */
export function bookScaleCss(scalePercent: number): string {
  return scalePercent === 100
    ? ""
    : `:root { --rd-book-zoom: ${scalePercent / 100}; }
body > * { zoom: ${scalePercent / 100} !important; }`;
}

/** bindEpubFootnotes 生成的弹层。颜色跟当前主题走，否则就是白底浅字 */
export function footnoteCss(background: string, color: string): string {
  return `
.tepub-footnote-backdrop {
  position: fixed; inset: 0; z-index: 9998; display: flex; align-items: center;
  justify-content: center; padding: 20px; box-sizing: border-box;
  background: rgba(28, 26, 22, 0.64); zoom: 1 !important;
}
.tepub-footnote-dialog {
  position: relative; width: min(90vw, 720px); max-height: 88vh; overflow: auto;
  padding: 16px; box-sizing: border-box; border-radius: 8px;
  background: ${background}; color: ${color};
  -webkit-user-select: text; user-select: text;
}
.tepub-footnote-dialog p { color: ${color} !important; }
.tepub-footnote-dialog img { display: block; max-width: 100%; height: auto; margin: 0 auto; }
`;
}

/**
 * 全书进度。页数要整本排一遍才知道，这里按章节文件大小加权，不用把整本书读进来。
 * 大小未知的章节按平均值算。
 */
export function bookProgressPercent(
  sizes: number[],
  chapter: number,
  fractionInChapter: number,
): number {
  if (!sizes.length) return 0;
  const known = sizes.filter((size) => size > 0);
  const average = known.length
    ? known.reduce((sum, size) => sum + size, 0) / known.length
    : 1;
  const weights = sizes.map((size) => (size > 0 ? size : average));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const index = Math.max(0, Math.min(weights.length - 1, chapter));
  let before = 0;
  for (let i = 0; i < index; i += 1) before += weights[i];
  const inChapter =
    Math.max(0, Math.min(1, fractionInChapter)) * weights[index];
  return Math.min(100, ((before + inChapter) / total) * 100);
}

export interface ReadingPosition {
  chapter: number;
  /** 章节内比例（0~1）。旧版进度没有它，这时用 spread 定位 */
  fraction: number | null;
  spread: number;
  /** 旧版滚动模式存的章内像素 */
  pixels?: number;
}

/** 解析已保存的进度，兼容旧版 {ch, sp} 和 {ch, sp, scrollOffset, mode} */
export function parseSavedPosition(
  raw: string | null,
  chapterCount: number,
): ReadingPosition {
  const start: ReadingPosition = { chapter: 0, fraction: null, spread: 0 };
  if (!raw || !raw.trim().startsWith("{")) return start;
  try {
    const saved = JSON.parse(raw);
    if (typeof saved?.ch !== "number") return start;
    return {
      chapter: Math.max(0, Math.min(chapterCount - 1, Math.floor(saved.ch))),
      fraction:
        typeof saved.fraction === "number"
          ? Math.max(0, Math.min(1, saved.fraction))
          : null,
      spread: typeof saved.sp === "number" && saved.sp > 0 ? saved.sp : 0,
      ...(typeof saved.scrollOffset === "number" && saved.scrollOffset > 0
        ? { pixels: saved.scrollOffset }
        : {}),
    };
  } catch {
    return start;
  }
}
