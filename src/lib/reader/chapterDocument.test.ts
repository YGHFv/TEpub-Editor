// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChapterBuilder,
  activateInlineStyles,
  decodeBookText,
  expandSelfClosedTags,
  resolveEpubPath,
  type ChapterIo,
} from "./chapterDocument";

const PNG = new Uint8Array([137, 80, 78, 71]);

function fakeIo(
  texts: Record<string, string>,
  binaries: Record<string, Uint8Array> = {},
) {
  const binaryCalls: string[][] = [];
  const textCalls: string[] = [];
  const io: ChapterIo = {
    readTexts: async (paths) => {
      textCalls.push(...paths);
      return Object.fromEntries(
        paths.filter((p) => p in texts).map((p) => [p, texts[p]]),
      );
    },
    readBinaries: async (paths) => {
      binaryCalls.push(paths);
      return Object.fromEntries(
        paths.filter((p) => p in binaries).map((p) => [p, binaries[p]]),
      );
    },
  };
  return { io, binaryCalls, textCalls };
}

function parse(html: string) {
  return new DOMParser().parseFromString(html, "text/html");
}

let urlCounter = 0;
beforeEach(() => {
  urlCounter = 0;
  URL.createObjectURL = vi.fn(() => `blob:test-${++urlCounter}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  document.head.innerHTML = "";
});

describe("resolveEpubPath", () => {
  it("resolves relative, parent, root and encoded references", () => {
    expect(resolveEpubPath("OEBPS/Text/a.xhtml", "../Images/x.png")).toBe(
      "OEBPS/Images/x.png",
    );
    expect(resolveEpubPath("OEBPS/Text/a.xhtml", "b.xhtml#note")).toBe(
      "OEBPS/Text/b.xhtml",
    );
    expect(resolveEpubPath("OEBPS/Text/a.xhtml", "/cover.png")).toBe(
      "cover.png",
    );
    expect(resolveEpubPath("OEBPS/a.xhtml", "图%20片.png")).toBe(
      "OEBPS/图 片.png",
    );
  });

  it("leaves external references and same-page anchors alone", () => {
    for (const ref of [
      "https://a.b/c.png",
      "data:image/png;base64,AA",
      "blob:x",
      "#note",
      "",
    ]) {
      expect(resolveEpubPath("OEBPS/a.xhtml", ref)).toBeNull();
    }
  });
});

describe("decodeBookText", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  // "中文" 的 GBK 编码
  const GBK = [0xd6, 0xd0, 0xce, 0xc4];
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

  it("reads plain and BOM-prefixed UTF-8", () => {
    const utf8 = new TextEncoder().encode("中文");
    expect(decodeBookText(utf8)).toBe("中文");
    expect(decodeBookText(bytes(0xef, 0xbb, 0xbf, ...utf8))).toBe("中文");
  });

  it("reads UTF-16 with a BOM", () => {
    expect(decodeBookText(bytes(0xff, 0xfe, 0x2d, 0x4e))).toBe("中");
    expect(decodeBookText(bytes(0xfe, 0xff, 0x4e, 0x2d))).toBe("中");
  });

  it("honors a declared encoding in XML, meta and CSS", () => {
    for (const prefix of [
      '<?xml version="1.0" encoding="GBK"?>',
      '<meta charset="gbk">',
      '@charset "gbk";',
    ]) {
      const text = decodeBookText(bytes(...ascii(prefix), ...GBK));
      expect(text).toBe(`${prefix}中文`);
    }
  });

  it("falls back to GB18030 for undeclared invalid UTF-8", () => {
    expect(decodeBookText(bytes(...GBK))).toBe("中文");
  });

  it("ignores an unknown declared encoding", () => {
    const prefix = '<?xml version="1.0" encoding="no-such"?>';
    const utf8 = new TextEncoder().encode("中文");
    expect(decodeBookText(bytes(...ascii(prefix), ...utf8))).toBe(
      `${prefix}中文`,
    );
  });
});

describe("expandSelfClosedTags", () => {
  it("expands non-void tags and keeps void tags", () => {
    expect(expandSelfClosedTags('<title/><a id="x"/><br/><img src="a"/>')).toBe(
      '<title></title><a id="x"></a><br/><img src="a"/>',
    );
  });

  it("does not cut a tag at a slash-bracket inside an attribute value", () => {
    const tag = '<a href="x/>y">t</a>';
    expect(expandSelfClosedTags(tag)).toBe(tag);
    expect(expandSelfClosedTags("<a title='p/>q' id=r/>")).toBe(
      "<a title='p/>q' id=r></a>",
    );
  });
});

describe("ChapterBuilder", () => {
  it("does not lose the chapter body to a self-closed title", async () => {
    const { io } = fakeIo({
      "a.xhtml": `<html><head><title/></head><body><p>正文</p></body></html>`,
    });
    const doc = parse((await new ChapterBuilder(io).build("a.xhtml")).html);
    expect(doc.querySelector("p")?.textContent).toBe("正文");
  });

  it("inlines stylesheets, resolves @import relative to each file and maps assets", async () => {
    const { io } = fakeIo(
      {
        "O/T/a.xhtml": `<html><head><link rel="stylesheet" href="../S/main.css"/></head><body><p>x</p></body></html>`,
        "O/S/main.css": `@charset "utf-8";@import url("sub/font.css");body{background:url(../I/bg.png)}`,
        "O/S/sub/font.css": `@font-face{font-family:F;src:url('../../F/f.ttf')}`,
      },
      { "O/I/bg.png": PNG, "O/F/f.ttf": PNG },
    );
    const doc = parse((await new ChapterBuilder(io).build("O/T/a.xhtml")).html);
    const css = doc.querySelector("style")?.textContent ?? "";
    expect(doc.querySelector("link")).toBeNull();
    expect(css).toContain("@font-face");
    expect(css).not.toContain("@import");
    expect(css).not.toContain("@charset");
    expect(css).not.toContain("tepub-asset:");
    expect(css.match(/blob:test-\d+/g)).toHaveLength(2);
  });

  it("inlines the primary stylesheet but drops alternate ones", async () => {
    const { io, textCalls } = fakeIo({
      "a.xhtml": `<html><head><link rel="stylesheet" href="day.css"/><link rel="stylesheet alternate" href="night.css"/></head><body><p>x</p></body></html>`,
      "day.css": `body{color:#111}`,
      "night.css": `body{color:#eee;background:#111}`,
    });
    const doc = parse((await new ChapterBuilder(io).build("a.xhtml")).html);
    const css = doc.querySelector("style")?.textContent ?? "";
    expect(css).toContain("#111");
    expect(css).not.toContain("#eee");
    // 备选表根本不读，省一次 IO
    expect(textCalls).not.toContain("night.css");
    expect(doc.querySelector("link")).toBeNull();
  });

  it("survives circular imports", async () => {
    const { io } = fakeIo({
      "a.xhtml": `<html><head><link rel="stylesheet" href="x.css"/></head><body></body></html>`,
      "x.css": `@import "y.css";p{color:red}`,
      "y.css": `@import "x.css";h1{color:blue}`,
    });
    const css =
      parse((await new ChapterBuilder(io).build("a.xhtml")).html).querySelector(
        "style",
      )?.textContent ?? "";
    expect(css).toContain("p{color:red}");
    expect(css).toContain("h1{color:blue}");
    expect(css).not.toContain("@import");
  });

  it("rewrites urls in chapter style blocks and defers style attributes", async () => {
    const { io } = fakeIo(
      {
        "O/a.xhtml": `<html><head><style>h1{background:url(i/h.png)}</style></head>
          <body style="background-image:url(i/b.png)"><p style="text-align:center">x</p></body></html>`,
      },
      { "O/i/h.png": PNG, "O/i/b.png": PNG },
    );
    const doc = parse((await new ChapterBuilder(io).build("O/a.xhtml")).html);
    expect(doc.querySelector("style")?.textContent).toMatch(/blob:test-\d+/);
    expect(doc.querySelector("[style]")).toBeNull();
    expect(doc.body.getAttribute("data-tepub-style")).toMatch(/blob:test-\d+/);
    activateInlineStyles(doc);
    expect(doc.querySelector("p")?.style.textAlign).toBe("center");
    expect(doc.querySelector("[data-tepub-style]")).toBeNull();
  });

  it("maps img and svg image to blobs and leaves external images alone", async () => {
    const { io } = fakeIo(
      {
        "O/T/a.xhtml": `<html><body><img src="../I/a.png"/><img src="https://x.y/z.png"/>
          <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="../I/a.png"/></svg></body></html>`,
      },
      { "O/I/a.png": PNG },
    );
    const doc = parse((await new ChapterBuilder(io).build("O/T/a.xhtml")).html);
    const imgs = doc.querySelectorAll("img");
    expect(imgs[0].getAttribute("src")).toBe("blob:test-1");
    expect(imgs[1].getAttribute("src")).toBe("https://x.y/z.png");
    expect(doc.querySelector("image")?.getAttribute("href")).toBe(
      "blob:test-1",
    );
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("strips scripts and handlers from the rendered copy", async () => {
    const { io } = fakeIo({
      "a.xhtml": `<html><body onload="x()"><script>bad()</script><img src="a.png" onerror="x()"/></body></html>`,
    });
    const doc = parse((await new ChapterBuilder(io).build("a.xhtml")).html);
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.body.hasAttribute("onload")).toBe(false);
    expect(doc.querySelector("img")?.hasAttribute("onerror")).toBe(false);
  });

  it("marks book styles with the app nonce so CSP lets them apply", async () => {
    const owner = document.createElement("style");
    owner.setAttribute("nonce", "n-1");
    document.head.appendChild(owner);
    const { io } = fakeIo({
      "a.xhtml": `<html><head><style nonce="evil">p{color:red}</style></head><body></body></html>`,
    });
    const doc = parse((await new ChapterBuilder(io).build("a.xhtml")).html);
    expect(doc.querySelector("style")?.getAttribute("nonce")).toBe("n-1");
  });

  it("reads a shared stylesheet and its assets once across chapters", async () => {
    const { io, binaryCalls, textCalls } = fakeIo(
      {
        "a.xhtml": `<html><head><link rel="stylesheet" href="s.css"/></head><body></body></html>`,
        "b.xhtml": `<html><head><link rel="stylesheet" href="s.css"/></head><body></body></html>`,
        "s.css": `body{background:url(i.png)}`,
      },
      { "i.png": PNG },
    );
    const builder = new ChapterBuilder(io);
    await builder.build("a.xhtml");
    await builder.build("b.xhtml");
    expect(textCalls.filter((p) => p === "s.css")).toHaveLength(1);
    expect(binaryCalls).toEqual([["i.png"]]);
  });

  it("keeps rendering when an asset or stylesheet is missing", async () => {
    const { io } = fakeIo({
      "a.xhtml": `<html><head><link rel="stylesheet" href="gone.css"/></head><body><img src="gone.png"/><p>x</p></body></html>`,
    });
    const doc = parse((await new ChapterBuilder(io).build("a.xhtml")).html);
    expect(doc.querySelector("p")?.textContent).toBe("x");
    expect(doc.querySelector("img")?.getAttribute("src")).toBe("gone.png");
  });

  it("does not leave internal markers behind for undeclared assets", async () => {
    const { io } = fakeIo({
      "a.xhtml": `<html><head><style>@font-face{font-family:F;src:url(gone.ttf)}</style></head><body></body></html>`,
    });
    const css =
      parse((await new ChapterBuilder(io).build("a.xhtml")).html).querySelector(
        "style",
      )?.textContent ?? "";
    expect(css).not.toContain("tepub-asset:");
    expect(css).toContain('url("data:,")');
  });

  it("keeps the first rule of a style block wrapped in CDATA", async () => {
    const { io } = fakeIo({
      "a.xhtml": `<html><head><style><![CDATA[ p{color:red} ]]></style></head><body></body></html>`,
    });
    const css =
      parse((await new ChapterBuilder(io).build("a.xhtml")).html).querySelector(
        "style",
      )?.textContent ?? "";
    expect(css).not.toContain("CDATA");
    expect(css).toContain("p{color:red}");
  });

  it("revokes every blob on dispose", async () => {
    const { io } = fakeIo(
      { "a.xhtml": `<html><body><img src="a.png"/></body></html>` },
      { "a.png": PNG },
    );
    const builder = new ChapterBuilder(io);
    await builder.build("a.xhtml");
    builder.dispose();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test-1");
  });

  it("does not allocate late assets after the reader closes during a read", async () => {
    let finishRead!: (data: Record<string, Uint8Array>) => void;
    const readBinaries = vi.fn(
      () =>
        new Promise<Record<string, Uint8Array>>((resolve) => {
          finishRead = resolve;
        }),
    );
    const builder = new ChapterBuilder({
      readTexts: async () => ({
        "a.xhtml": '<html><body><img src="a.png"/></body></html>',
      }),
      readBinaries,
    });
    const pending = builder.build("a.xhtml");
    await vi.waitFor(() => expect(readBinaries).toHaveBeenCalled());
    builder.dispose();
    finishRead({ "a.png": PNG });
    await expect(pending).rejects.toThrow(/closed/i);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("reports held assets and revokes a shared asset only when its last holder releases", async () => {
    const { io, binaryCalls } = fakeIo(
      {
        "a.xhtml": `<html><head><link rel="stylesheet" href="s.css"/></head><body><img src="only-a.png"/></body></html>`,
        "b.xhtml": `<html><head><link rel="stylesheet" href="s.css"/></head><body></body></html>`,
        "s.css": `@font-face{font-family:F;src:url(f.ttf)}`,
      },
      { "f.ttf": PNG, "only-a.png": PNG },
    );
    const builder = new ChapterBuilder(io);
    const a = await builder.build("a.xhtml");
    const b = await builder.build("b.xhtml");
    expect(a.assets.sort()).toEqual(["f.ttf", "only-a.png"]);
    expect(b.assets).toEqual(["f.ttf"]);
    // 字体 blob 的 URL 在 b 的样式里（b 只引用了字体），拿它做断言，不依赖编号顺序
    const fontUrl = parse(b.html)
      .querySelector("style")!
      .textContent!.match(/blob:test-\d+/)![0];

    // a 离开缓存：独占的图片立刻释放，共享字体还被 b 持有
    builder.release(a.assets);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(fontUrl);

    // b 也离开：字体最后一个持有者走了，这才 revoke
    builder.release(b.assets);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(fontUrl);

    // 释放后再构建会重新读取并创建新 blob，而不是用已失效的 URL
    const again = await builder.build("b.xhtml");
    const againUrl = parse(again.html)
      .querySelector("style")!
      .textContent!.match(/blob:test-\d+/)![0];
    expect(againUrl).not.toBe(fontUrl);
    expect(binaryCalls).toHaveLength(2);
  });

  it("does not count assets that failed to load", async () => {
    const { io } = fakeIo({
      "a.xhtml": `<html><body><img src="gone.png"/></body></html>`,
    });
    const built = await new ChapterBuilder(io).build("a.xhtml");
    expect(built.assets).toEqual([]);
  });

  it("rejects when the chapter itself cannot be read", async () => {
    const { io } = fakeIo({});
    await expect(new ChapterBuilder(io).build("a.xhtml")).rejects.toThrow(
      "a.xhtml",
    );
  });
});
