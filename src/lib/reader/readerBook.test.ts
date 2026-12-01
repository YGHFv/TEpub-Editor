// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildToc,
  collectSizes,
  openReaderBook,
  type FileNode,
} from "./readerBook";
import type { WebEpubNavItem } from "$lib/webEpub";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
}));
vi.mock("$lib/platform", () => ({ platform: { invoke: native.invoke } }));
vi.mock("$lib/epubCache", () => ({
  acquireEpub: native.acquire,
  releaseEpub: native.release,
}));

describe("closing during book loading", () => {
  beforeEach(() => {
    native.invoke.mockReset();
    native.acquire.mockReset();
    native.release.mockReset();
  });

  it("does not acquire extraction after closing during preparation", async () => {
    let finish!: (value: unknown) => void;
    native.invoke.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const controller = new AbortController();
    const opened = openReaderBook(
      "source.epub",
      vi.fn(),
      "holder",
      controller.signal,
    );
    controller.abort();
    finish({ processedPath: "prepared.epub" });
    await expect(opened).rejects.toMatchObject({ name: "AbortError" });
    expect(native.acquire).not.toHaveBeenCalled();
  });

  it("releases an extraction that finishes after the view is destroyed", async () => {
    native.invoke.mockResolvedValue({ processedPath: "prepared.epub" });
    let finish!: (value: FileNode[]) => void;
    native.acquire.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const controller = new AbortController();
    const opened = openReaderBook(
      "source.epub",
      vi.fn(),
      "holder",
      controller.signal,
    );
    await vi.waitFor(() => expect(native.acquire).toHaveBeenCalled());
    controller.abort();
    finish([]);
    await expect(opened).rejects.toMatchObject({ name: "AbortError" });
    expect(native.release).toHaveBeenCalledExactlyOnceWith(
      "prepared.epub",
      "holder",
    );
  });

  it("releases an extraction if closing while metadata is being read", async () => {
    const encoder = new TextEncoder();
    let finish!: (value: Uint8Array) => void;
    native.invoke.mockImplementation(
      async (command: string, args: { filePath: string }) => {
        if (command === "prepare_epub_for_open")
          return { processedPath: "prepared.epub" };
        if (args.filePath === "META-INF/container.xml") {
          return encoder.encode(
            '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
          );
        }
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    native.acquire.mockResolvedValue([]);
    const controller = new AbortController();
    const opened = openReaderBook(
      "source.epub",
      vi.fn(),
      "holder",
      controller.signal,
    );
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    controller.abort();
    finish(
      encoder.encode(
        '<package><metadata/><manifest><item id="ch" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch"/></spine></package>',
      ),
    );
    await expect(opened).rejects.toMatchObject({ name: "AbortError" });
    expect(native.release).toHaveBeenCalledExactlyOnceWith(
      "prepared.epub",
      "holder",
    );
  });
});

const nav = (
  label: string,
  href: string,
  fullPath: string,
  children?: WebEpubNavItem[],
): WebEpubNavItem => ({ label, href, fullPath, children });

describe("collectSizes", () => {
  it("flattens nested folders and keeps only leaves with a real size", () => {
    const tree: FileNode[] = [
      {
        path: "OEBPS",
        children: [
          { path: "OEBPS/a.xhtml", size: 120 },
          { path: "OEBPS/empty.xhtml", size: 0 },
          { path: "OEBPS/unknown.xhtml" },
          {
            path: "OEBPS/Text",
            children: [{ path: "OEBPS/Text/b.xhtml", size: 80 }],
          },
        ],
      },
    ];
    const sizes = new Map<string, number>();
    collectSizes(tree, sizes);
    expect(sizes.get("OEBPS/a.xhtml")).toBe(120);
    expect(sizes.get("OEBPS/Text/b.xhtml")).toBe(80);
    // size 为 0 或缺省的叶子不进表，免得把「未知」当成「空章节」参与进度估算
    expect(sizes.has("OEBPS/empty.xhtml")).toBe(false);
    expect(sizes.has("OEBPS/unknown.xhtml")).toBe(false);
    expect(sizes.size).toBe(2);
  });
});

describe("buildToc", () => {
  const spine = ["OEBPS/ch1.xhtml", "OEBPS/ch2.xhtml"];

  it("maps hrefs to spine indexes and extracts fragments", () => {
    const titles = new Map<string, string>();
    const toc = buildToc(
      [nav("第一章", "ch1.xhtml#sec2", "OEBPS/ch1.xhtml")],
      spine,
      titles,
    );
    expect(toc[0].spineIdx).toBe(0);
    expect(toc[0].fragment).toBe("sec2");
    expect(toc[0].title).toBe("第一章");
    // 章节标题按首次出现记录
    expect(titles.get("OEBPS/ch1.xhtml")).toBe("第一章");
  });

  it("marks entries outside the spine as -1 and keeps only the first label per path", () => {
    const titles = new Map<string, string>();
    const toc = buildToc(
      [
        nav("一", "ch1.xhtml", "OEBPS/ch1.xhtml"),
        nav("别名", "ch1.xhtml", "OEBPS/ch1.xhtml"),
        nav("附录", "appendix.xhtml", "OEBPS/appendix.xhtml"),
      ],
      spine,
      titles,
    );
    expect(toc[0].spineIdx).toBe(0);
    expect(toc[1].spineIdx).toBe(0);
    expect(toc[2].spineIdx).toBe(-1);
    // 同一路径只记第一个 label
    expect(titles.get("OEBPS/ch1.xhtml")).toBe("一");
  });

  it("falls back to a placeholder for empty labels and recurses into children", () => {
    const titles = new Map<string, string>();
    const toc = buildToc(
      [nav("", "", "", [nav("子節", "ch2.xhtml", "OEBPS/ch2.xhtml")])],
      spine,
      titles,
    );
    expect(toc[0].title).toBe("(未命名)");
    expect(toc[0].spineIdx).toBe(-1);
    expect(toc[0].children[0].spineIdx).toBe(1);
    expect(toc[0].children[0].title).toBe("子節");
  });

  it("keeps fragment from the raw href even when fullPath dropped it", () => {
    const titles = new Map<string, string>();
    const toc = buildToc(
      [nav("注", "ch1.xhtml#note-3", "OEBPS/ch1.xhtml")],
      spine,
      titles,
    );
    expect(toc[0].fragment).toBe("note-3");
  });
});
