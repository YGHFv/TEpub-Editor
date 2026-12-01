import fs from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

const html = fs.readFileSync(new URL("../app.html", import.meta.url), "utf8");
const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const fallbackStyle = html.match(/<style>([\s\S]*?)<\/style>/)?.[1];

async function firstPaint(
  settings: Record<string, unknown>,
  runtime: "tauri" | "guest" | "account",
  systemDark = false,
) {
  if (!inlineScript || !fallbackStyle)
    throw new Error("Missing startup appearance code");
  const window = new Window({ url: "http://localhost:1420/" });
  try {
    window.document.head.innerHTML = `<meta name="theme-color" content="#f4f2ef"><style>${fallbackStyle}</style>`;
    window.matchMedia = (() => ({
      matches: systemDark,
    })) as unknown as typeof window.matchMedia;
    // 放入相反作用域的设置，确保首帧不会混用桌面、访客和账号偏好。
    window.localStorage.setItem(
      "app-settings",
      JSON.stringify({ uiTheme: "light", uiPalette: "warm" }),
    );
    window.sessionStorage.setItem(
      "tepub-web-guest-settings",
      JSON.stringify({ uiTheme: "light", uiPalette: "warm" }),
    );
    if (runtime === "tauri") {
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {} });
      window.localStorage.setItem("app-settings", JSON.stringify(settings));
    } else if (runtime === "account") {
      window.localStorage.setItem(
        "tepub-web-auth",
        JSON.stringify({ username: "PaletteUser" }),
      );
      window.localStorage.setItem(
        "tepub-web-account-settings:paletteuser",
        JSON.stringify(settings),
      );
    } else {
      window.sessionStorage.setItem(
        "tepub-web-guest-settings",
        JSON.stringify(settings),
      );
    }

    window.eval(inlineScript);
    const root = window.document.documentElement;
    return {
      theme: root.dataset.theme,
      palette: root.dataset.palette,
      scheme: root.style.colorScheme,
      meta: window.document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute("content"),
      rootBackground: window.getComputedStyle(root).backgroundColor,
      bodyBackground: window.getComputedStyle(window.document.body)
        .backgroundColor,
    };
  } finally {
    await window.happyDOM.close();
  }
}

describe.each(["tauri", "guest", "account"] as const)(
  "%s first-paint appearance",
  (runtime) => {
    it.each([
      ["light", "warm", "#f4f2ef"],
      ["dark", "warm", "#1b1a18"],
      ["light", "classic", "#eef4f8"],
      ["dark", "classic", "#191e26"],
    ])(
      "paints %s / %s before app CSS or hydration",
      async (theme, palette, color) => {
        expect(
          await firstPaint({ uiTheme: theme, uiPalette: palette }, runtime),
        ).toEqual({
          theme,
          palette,
          scheme: theme,
          meta: color,
          rootBackground: color,
          bodyBackground: color,
        });
      },
    );

    it("follows the system while preserving the palette", async () => {
      expect(
        await firstPaint(
          { uiTheme: "system", uiPalette: "classic" },
          runtime,
          true,
        ),
      ).toMatchObject({
        theme: "dark",
        palette: "classic",
        meta: "#191e26",
      });
    });

    it("defaults old settings to warm and migrates legacy theme aliases", async () => {
      expect(await firstPaint({}, runtime, true)).toMatchObject({
        theme: "dark",
        palette: "warm",
        meta: "#1b1a18",
      });
      expect(
        await firstPaint(
          { uiTheme: "classic", uiPalette: "invalid" },
          runtime,
          true,
        ),
      ).toMatchObject({
        theme: "light",
        palette: "warm",
        meta: "#f4f2ef",
      });
    });
  },
);
