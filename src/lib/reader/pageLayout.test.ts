import { describe, expect, it } from "vitest";
import {
  bookProgressPercent,
  bookScaleCss,
  clampSpread,
  computePageLayout,
  countSpreads,
  MIN_VERTICAL_MARGIN,
  paginatedLayoutCss,
  parseSavedPosition,
  spreadFraction,
  spreadFromFraction,
  themeOverrideCss,
} from "./pageLayout";

const base = { marginRatioH: 0.04, marginRatioV: 0.02 };

describe("computePageLayout", () => {
  it("makes every spread advance by exactly one window width", () => {
    for (const twoColumns of [false, true]) {
      const layout = computePageLayout({
        width: 1400,
        height: 800,
        twoColumns,
        ...base,
      });
      const columnStride = layout.columnWidth + layout.columnGap;
      expect(columnStride * layout.columns).toBe(layout.width);
      expect(layout.spreadWidth).toBe(layout.width);
    }
  });

  it("keeps two columns aligned when the window width is odd", () => {
    const layout = computePageLayout({
      width: 1201,
      height: 800,
      twoColumns: true,
      ...base,
    });
    const { columnWidth, columnGap, spreadWidth } = layout;
    expect(spreadWidth).toBe((columnWidth + columnGap) * 2);
    expect(spreadWidth).toBe(1200);
  });

  it("keeps the status bar clear and survives tiny windows", () => {
    const small = computePageLayout({
      width: 100,
      height: 80,
      twoColumns: false,
      marginRatioH: 0,
      marginRatioV: 0,
    });
    expect(small.marginV).toBe(MIN_VERTICAL_MARGIN);
    expect(small.columnWidth).toBeGreaterThan(0);
  });
});

describe("spread math", () => {
  const layout = computePageLayout({
    width: 1000,
    height: 800,
    twoColumns: false,
    ...base,
  });

  it("counts spreads from the column overflow width", () => {
    const { marginH, columnWidth, columnGap } = layout;
    const overflow = (n: number) =>
      marginH + n * columnWidth + (n - 1) * columnGap;
    expect(countSpreads(layout.width, layout)).toBe(1);
    expect(countSpreads(overflow(2), layout)).toBe(2);
    expect(countSpreads(overflow(7), layout)).toBe(7);
  });

  it("counts two-column spreads, rounding a lone last column up", () => {
    const double = computePageLayout({
      width: 1000,
      height: 800,
      twoColumns: true,
      ...base,
    });
    const { marginH, columnWidth, columnGap } = double;
    const overflow = (n: number) =>
      marginH + n * columnWidth + (n - 1) * columnGap;
    expect(countSpreads(overflow(2), double)).toBe(1);
    expect(countSpreads(overflow(3), double)).toBe(2);
    expect(countSpreads(overflow(4), double)).toBe(2);
  });

  it("round-trips a position through its fraction", () => {
    for (const total of [1, 2, 7, 33]) {
      for (let spread = 0; spread < total; spread += 1) {
        expect(spreadFromFraction(spreadFraction(spread, total), total)).toBe(
          spread,
        );
      }
    }
  });

  it("keeps a fraction inside the chapter when the page count changes", () => {
    expect(spreadFromFraction(0.5, 10)).toBe(5);
    expect(spreadFromFraction(1, 10)).toBe(9);
    expect(clampSpread(99, 3)).toBe(2);
    expect(clampSpread(-1, 3)).toBe(0);
  });
});

describe("generated css", () => {
  it("emits nothing for the book theme at 100%, so it matches the editor preview", () => {
    expect(bookScaleCss(100)).toBe("");
    expect(bookScaleCss(120)).toContain("zoom: 1.2");
  });

  it("only forces fonts when the reader was asked to", () => {
    const typography = {
      fontSize: 19,
      lineHeight: 1.85,
      paragraphSpacing: 0.6,
      bodyColor: "#222",
      bodyWeight: 500,
      userFont: "",
      useBookFonts: true,
    };
    expect(themeOverrideCss(typography)).not.toContain("font-family");
    expect(themeOverrideCss({ ...typography, useBookFonts: false })).toContain(
      "font-family",
    );
    expect(themeOverrideCss({ ...typography, userFont: 'a"b' })).toContain(
      'font-family: "ab"',
    );
  });

  it("uses the exact column metrics in the paginated rules", () => {
    const layout = computePageLayout({
      width: 1000,
      height: 800,
      twoColumns: false,
      ...base,
    });
    const css = paginatedLayoutCss(layout);
    expect(css).toContain(`column-width: ${layout.columnWidth}px`);
    expect(css).toContain(`column-gap: ${layout.columnGap}px`);
  });
});

describe("bookProgressPercent", () => {
  it("weights chapters by file size and stays within 0..100", () => {
    expect(bookProgressPercent([100, 300], 1, 0)).toBe(25);
    expect(bookProgressPercent([100, 300], 1, 1)).toBe(100);
    expect(bookProgressPercent([], 0, 0)).toBe(0);
  });

  it("treats unknown sizes as average", () => {
    expect(bookProgressPercent([0, 0], 1, 0)).toBe(50);
    expect(bookProgressPercent([100, 0, 100], 2, 0)).toBeCloseTo(66.67, 1);
  });
});

describe("parseSavedPosition", () => {
  it("reads new and legacy progress formats", () => {
    expect(parseSavedPosition('{"ch":2,"sp":3,"fraction":0.4}', 10)).toEqual({
      chapter: 2,
      fraction: 0.4,
      spread: 3,
    });
    expect(parseSavedPosition('{"ch":2,"sp":3}', 10)).toEqual({
      chapter: 2,
      fraction: null,
      spread: 3,
    });
    expect(
      parseSavedPosition(
        '{"ch":1,"sp":0,"scrollOffset":80,"mode":"scroll"}',
        10,
      ),
    ).toEqual({ chapter: 1, fraction: null, spread: 0, pixels: 80 });
  });

  it("clamps to the book and ignores junk", () => {
    expect(parseSavedPosition('{"ch":99,"sp":0}', 3).chapter).toBe(2);
    for (const raw of [null, "", "12", "{oops", '{"ch":"x"}']) {
      expect(parseSavedPosition(raw, 3)).toEqual({
        chapter: 0,
        fraction: null,
        spread: 0,
      });
    }
  });
});
