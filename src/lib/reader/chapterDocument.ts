/**
 * 阅读器的章节文档构建：和 EPUB 编辑器预览同一套方案。
 *
 * 每章是一份独立文档，放进 sandbox iframe 渲染。书的 `body`、`html`、`p` 选择器
 * 原样生效，不用再改写成 .epub-body，也不会污染别的页面。外链样式内联成带 nonce 的
 * style，图片和字体换成 blob URL，不依赖 asset 协议的放行范围。
 *
 * 比编辑器预览多做三件事（真书都用得到）：
 * - 递归内联 @import：srcdoc 文档没有可用的基准路径，相对 @import 解析不出来；
 * - 章节内 style 块和 style 属性里的 url() 也要换成 blob；
 * - style 属性会被带 nonce 的 CSP 拦下，先挪到 data 属性，加载后走 CSSOM 恢复。
 */
import { currentStyleNonce, safeEpubDocument } from "../epubEditor/safeContent";

export interface ChapterIo {
  /** 读文本文件。读不到的路径不要放进结果，也不要抛错。 */
  readTexts(paths: string[]): Promise<Record<string, string>>;
  /** 读二进制文件。读不到的路径不要放进结果，也不要抛错。 */
  readBinaries(
    paths: string[],
  ): Promise<Record<string, ArrayBuffer | Uint8Array>>;
}

/** build 的产物：可直接放进 iframe srcdoc 的 HTML + 本章占用的资源路径 */
export interface BuiltChapter {
  html: string;
  /** 本章引用且已转成 blob 的资源路径，章节离开缓存时交回 release() */
  assets: string[];
}

const XLINK_NS = "http://www.w3.org/1999/xlink";
const ASSET_MARK = "tepub-asset:";
const INLINE_STYLE_ATTR = "data-tepub-style";
const VOID_TAGS =
  "area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr";
// 属性按语法逐个匹配：属性值里出现 "/>" 时不能把标签切断
const SELF_CLOSED_RE = new RegExp(
  `<(?!(?:${VOID_TAGS})\\b)([a-zA-Z][\\w:.-]*)((?:\\s+[^\\s=<>/"']+(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'<>]+))?)*)\\s*/>`,
  "g",
);
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*?))\s*\)/gi;
const CSS_IMPORT_RE =
  /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*?))\s*\)|"([^"]*)"|'([^']*)')[^;]*;/gi;
const CSS_CHARSET_RE = /@charset\s+[^;]+;/gi;
/** 书里声明了却没打包的资源（字体子集化后很常见）：空 data URL 不违反 CSP，加载失败也不影响显示 */
const MISSING_ASSET_URL = "data:,";

const MIME_BY_EXT: Record<string, string> = {
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  eot: "application/vnd.ms-fontobject",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
};

/**
 * 解码书内文本：先看 BOM，再看文件头声明的编码。都没有时按 UTF-8 严格解码，
 * 不合法就当 GB18030（老的中文 EPUB 常不写声明）。
 */
export function decodeBookText(bytes: Uint8Array): string {
  const decode = (label: string, fatal = false) =>
    new TextDecoder(label, { fatal }).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode("utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode("utf-16be");
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return decode("utf-8");
  }
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const declared = (head.match(
    /<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i,
  ) ??
    head.match(/<meta[^>]*\bcharset\s*=\s*["']?([\w.:-]+)/i) ??
    head.match(/^\s*@charset\s+["']([\w.:-]+)["']/i))?.[1];
  if (declared) {
    try {
      return decode(declared);
    } catch {
      // 不认识的编码名按没声明处理
    }
  }
  try {
    return decode("utf-8", true);
  } catch {
    return decode("gb18030");
  }
}

export function mimeForPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function isExternalUrl(url: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 把书内相对引用解析成解压目录里的路径；书外链接返回 null。 */
export function resolveEpubPath(
  basePath: string,
  reference: string,
): string | null {
  const trimmed = reference.trim();
  if (!trimmed || isExternalUrl(trimmed)) return null;
  const clean = safeDecode(trimmed.split(/[?#]/)[0]);
  if (!clean) return null;
  const stack = clean.startsWith("/") ? [] : basePath.split("/").slice(0, -1);
  for (const part of clean.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

/**
 * XHTML 的 `<title/>`、`<a id="x"/>` 按 HTML 解析不算闭合：`<title/>` 会把整章吞成
 * 标题文本，页面一片空白。解析前展开成成对标签。
 */
export function expandSelfClosedTags(source: string): string {
  return source.replace(SELF_CLOSED_RE, "<$1$2></$1>");
}

/** 把 css 里的 url() 换成带标记的书内路径，等资源读完再统一换成 blob */
function markCssUrls(css: string, basePath: string): string {
  return css.replace(CSS_URL_RE, (match, dq, sq, bare) => {
    const path = resolveEpubPath(basePath, dq ?? sq ?? bare ?? "");
    return path ? `url("${ASSET_MARK}${encodeURI(path)}")` : match;
  });
}

function markedPaths(css: string): string[] {
  const found = new Set<string>();
  const re = new RegExp(`${ASSET_MARK}([^"]*)`, "g");
  for (const match of css.matchAll(re)) found.add(safeDecode(match[1]));
  return [...found];
}

export class ChapterBuilder {
  private disposed = false;
  private readonly cssCache = new Map<string, Promise<string>>();
  private readonly blobUrls = new Map<string, string>();
  /** 每个资源被多少张「已缓存/在屏章节」引用；归零才 revoke */
  private readonly refCounts = new Map<string, number>();

  constructor(private readonly io: ChapterIo) {}

  /** 书关闭时调用，释放所有 blob */
  dispose(): void {
    this.disposed = true;
    for (const url of this.blobUrls.values()) URL.revokeObjectURL(url);
    this.blobUrls.clear();
    this.refCounts.clear();
    this.cssCache.clear();
  }

  /**
   * 章节离开缓存时调用，归还 build 时报出的资源列表。共享资源（尤其外链样式表里的
   * 字体，被几百章引用）按引用计数，只有最后一章归还时才真正 revoke，避免误伤仍被
   * 其它缓存章节引用的图/字。列表由调用方随缓存条目保存，所以与章节路径是否唯一无关。
   */
  release(assets: readonly string[]): void {
    for (const path of assets) {
      const left = (this.refCounts.get(path) ?? 1) - 1;
      if (left > 0) {
        this.refCounts.set(path, left);
        continue;
      }
      this.refCounts.delete(path);
      const url = this.blobUrls.get(path);
      if (url) URL.revokeObjectURL(url);
      this.blobUrls.delete(path);
    }
  }

  private async readText(path: string): Promise<string | null> {
    this.assertOpen();
    const result = await this.io.readTexts([path]);
    this.assertOpen();
    return result[path] ?? null;
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error("Reader is closed");
  }

  private async ensureAssets(paths: string[]): Promise<void> {
    this.assertOpen();
    const missing = [...new Set(paths)].filter((p) => !this.blobUrls.has(p));
    if (!missing.length) return;
    const data = await this.io.readBinaries(missing);
    // dispose() may run while native I/O is pending. Never recreate blobs afterward.
    this.assertOpen();
    for (const [path, bytes] of Object.entries(data)) {
      if (this.blobUrls.has(path)) continue;
      const blob = new Blob([bytes as BlobPart], { type: mimeForPath(path) });
      this.blobUrls.set(path, URL.createObjectURL(blob));
    }
  }

  /** 内联 @import 并标记 url()。visiting 防循环引用。 */
  private async flattenCss(
    css: string,
    basePath: string,
    visiting: Set<string>,
  ): Promise<string> {
    const imports = [...css.matchAll(CSS_IMPORT_RE)];
    const inlined = new Map<string, string>();
    for (const match of imports) {
      const ref =
        match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "";
      const path = resolveEpubPath(basePath, ref);
      if (!path) continue;
      if (visiting.has(path)) {
        inlined.set(match[0], "");
        continue;
      }
      const text = await this.readText(path);
      inlined.set(
        match[0],
        text === null
          ? ""
          : await this.flattenCss(text, path, new Set([...visiting, path])),
      );
    }
    const withoutImports = css
      .replace(CSS_CHARSET_RE, "")
      .replace(CSS_IMPORT_RE, (match) => inlined.get(match) ?? match);
    return markCssUrls(withoutImports, basePath);
  }

  /** 外链样式表：同一文件被几百章引用，只处理一次 */
  private stylesheet(path: string): Promise<string> {
    let pending = this.cssCache.get(path);
    if (!pending) {
      pending = this.readText(path).then((text) =>
        text === null ? "" : this.flattenCss(text, path, new Set([path])),
      );
      this.cssCache.set(path, pending);
    }
    return pending;
  }

  private applyAssetUrls(css: string): string {
    return css.replace(
      new RegExp(`${ASSET_MARK}([^"]*)`, "g"),
      (_match, encoded) =>
        this.blobUrls.get(safeDecode(encoded)) ?? MISSING_ASSET_URL,
    );
  }

  /**
   * 生成可以直接放进 iframe srcdoc 的整页 HTML。
   * 同时报出本章持有的资源路径：调用方把它和缓存条目一起保存，淘汰时交给 release。
   */
  async build(chapterPath: string): Promise<BuiltChapter> {
    const source = await this.readText(chapterPath);
    if (source === null) throw new Error(`章节不存在：${chapterPath}`);
    const doc = safeEpubDocument(expandSelfClosedTags(source));
    const nonce = currentStyleNonce();
    const styleTargets: { element: HTMLStyleElement; css: string }[] = [];
    const assets: string[] = [];

    const addStyle = (element: HTMLStyleElement, css: string) => {
      styleTargets.push({ element, css });
      assets.push(...markedPaths(css));
    };

    for (const link of Array.from(
      doc.querySelectorAll<HTMLLinkElement>("link"),
    )) {
      // rel 是空格分隔的 token 列表：rel="alternate stylesheet" 是备选样式表，
      // 浏览器默认不启用它，不能当主样式内联进来（否则夜间/大字备选表会覆盖正文）
      const rels = (link.getAttribute("rel") || "stylesheet")
        .toLowerCase()
        .split(/\s+/);
      const path = resolveEpubPath(
        chapterPath,
        link.getAttribute("href") || "",
      );
      if (!rels.includes("stylesheet") || rels.includes("alternate") || !path) {
        link.remove();
        continue;
      }
      const style = doc.createElement("style");
      link.replaceWith(style);
      addStyle(style, await this.stylesheet(path));
    }
    for (const style of Array.from(doc.querySelectorAll("style"))) {
      if (styleTargets.some((target) => target.element === style)) continue;
      const css = await this.flattenCss(
        style.textContent || "",
        chapterPath,
        new Set([chapterPath]),
      );
      addStyle(style, css);
    }

    const inlineTargets: { element: Element; css: string }[] = [];
    for (const element of Array.from(doc.querySelectorAll("[style]"))) {
      const css = markCssUrls(element.getAttribute("style") || "", chapterPath);
      inlineTargets.push({ element, css });
      assets.push(...markedPaths(css));
    }

    const imageTargets: { element: Element; path: string; svg: boolean }[] = [];
    for (const element of Array.from(doc.querySelectorAll("img, image"))) {
      const svg = element.tagName.toLowerCase() === "image";
      const ref = svg
        ? element.getAttributeNS(XLINK_NS, "href") ||
          element.getAttribute("xlink:href") ||
          element.getAttribute("href")
        : element.getAttribute("src");
      const path = ref ? resolveEpubPath(chapterPath, ref) : null;
      if (!path) continue;
      imageTargets.push({ element, path, svg });
      assets.push(path);
    }

    await this.ensureAssets(assets);
    this.assertOpen();

    // 只登记真的拿到 blob 的资源（读失败的会落到 MISSING_ASSET_URL，没有可释放的东西）
    const held = [...new Set(assets)].filter((p) => this.blobUrls.has(p));
    for (const path of held) {
      this.refCounts.set(path, (this.refCounts.get(path) ?? 0) + 1);
    }

    for (const { element, css } of styleTargets) {
      // DOMParser 文档继承页面 CSP：先写 nonce 再写内容，否则每个 style 都报一条拦截
      if (nonce) element.setAttribute("nonce", nonce);
      element.textContent = this.applyAssetUrls(css);
    }
    for (const { element, css } of inlineTargets) {
      element.setAttribute(INLINE_STYLE_ATTR, this.applyAssetUrls(css));
      element.removeAttribute("style");
    }
    for (const { element, path, svg } of imageTargets) {
      const url = this.blobUrls.get(path);
      if (!url) continue;
      if (!svg) {
        element.setAttribute("src", url);
        continue;
      }
      element.setAttributeNS(XLINK_NS, "xlink:href", url);
      element.setAttribute("href", url);
    }
    return {
      html: `<!doctype html>${doc.documentElement.outerHTML}`,
      assets: held,
    };
  }
}

/** iframe 加载后恢复 style 属性：CSSOM 赋值不受 CSP 的 style-src 限制 */
export function activateInlineStyles(doc: Document): void {
  for (const element of Array.from(
    doc.querySelectorAll<HTMLElement>(`[${INLINE_STYLE_ATTR}]`),
  )) {
    element.style.cssText = element.getAttribute(INLINE_STYLE_ATTR) || "";
    element.removeAttribute(INLINE_STYLE_ATTR);
  }
}
