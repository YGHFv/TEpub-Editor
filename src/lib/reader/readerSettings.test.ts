import { describe, expect, it } from "vitest";
import {
  bodyTextColor,
  DEFAULT_READER_SETTINGS,
  parseReaderSettings,
} from "./readerSettings";

describe("parseReaderSettings", () => {
  it("defaults to the book's own styling", () => {
    expect(parseReaderSettings(null).themePreset).toBe("book");
    expect(parseReaderSettings("{oops")).toEqual(DEFAULT_READER_SETTINGS);
  });

  it("keeps a theme the user actually picked, including the old presets", () => {
    const saved = parseReaderSettings(
      JSON.stringify({ themePreset: "sepia", themePresetExplicit: true }),
    );
    expect(saved.themePreset).toBe("sepia");
    expect(saved.themePresetExplicit).toBe(true);
  });

  it("does not treat an old stored default as a choice", () => {
    expect(
      parseReaderSettings(JSON.stringify({ themePreset: "paper" })).themePreset,
    ).toBe("book");
    expect(
      parseReaderSettings(
        JSON.stringify({ themePreset: "nope", themePresetExplicit: true }),
      ).themePreset,
    ).toBe("book");
  });

  it("migrates the legacy readMode and ignores wrong types", () => {
    const saved = parseReaderSettings(
      JSON.stringify({
        readMode: "landscape",
        fontSize: "big",
        wheelTurnPage: 0,
      }),
    );
    expect(saved.columnLayout).toBe("double");
    expect(saved.fontSize).toBe(DEFAULT_READER_SETTINGS.fontSize);
    expect(saved.wheelTurnPage).toBe(true);
  });
});

describe("bodyTextColor", () => {
  it("resolves to a concrete color for each tone", () => {
    expect(bodyTextColor("sepia", "theme")).toBe("#5c4a32");
    expect(bodyTextColor("dark", "black")).toBe("#ffffff");
    expect(bodyTextColor("snow", "black")).toBe("#111111");
    expect(bodyTextColor("book", "deep")).toBe("#2f2a22");
  });
});
