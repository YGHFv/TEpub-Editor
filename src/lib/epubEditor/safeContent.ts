import DOMPurify from "dompurify";

const STYLE_BLOCK_RE = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;
const STYLE_MARKUP_RE = /<!\[CDATA\[|\]\]>|<!--|-->/g;

/** XHTML 书的 style 块常包 CDATA 或 HTML 注释；这些标记在 CSS 里没有含义，直接摘掉 */
function stripStyleMarkup(css: string): string {
  return css.replace(STYLE_MARKUP_RE, "");
}

let styleSlotSeq = 0;

/**
 * 把每个 <style> 的内容换成唯一的纯字母占位符，返回替换后的原文与逐块 CSS。
 *
 * DOMPurify 的 SAFE_FOR_XML 检查一旦看到 style 文本里出现 `<` 后跟字母 / `/` / `!`，
 * 就判定「literal text 里混进了标记」，把整个 <style> 删掉 —— 触发条件在真实书里很常见：
 * CSS 注释里提到标签名（`/* <h1> 标题 *​/`）、content 字符串里的 `<b>`，或
 * `url("data:image/svg+xml,<svg …")`。命中后该章所有内嵌样式一起消失，排版退化成无样式，
 * 靠 display:none 隐藏的脚注原文还会被暴露出来。CSS 本来就不由 DOMPurify 解析，
 * 先摘出、清洗完再写回即可绕开这条检查。
 */
function slotStyleBlocks(
  source: string,
): { source: string; blocks: string[]; replace: (html: string) => string } {
  const blocks: string[] = [];
  // 前缀带自增序号，避免正文恰好含同样文本时被误替换
  const prefix = `tepubstyleslot${++styleSlotSeq}z`;
  const slotted = source.replace(
    STYLE_BLOCK_RE,
    (_match, open: string, css: string, close: string) => {
      const token = `${prefix}${blocks.length}end`;
      blocks.push(stripStyleMarkup(css));
      return `${open}${token}${close}`;
    },
  );
  const re = new RegExp(`${prefix}(\\d+)end`, "g");
  return {
    source: slotted,
    blocks,
    // 函数式替换：CSS 里的 `$&`、`$1` 不会被当成替换模式
    replace: (html) =>
      blocks.length
        ? html.replace(re, (match, index: string) => {
            const css = blocks[Number(index)];
            return css === undefined ? match : css;
          })
        : html,
  };
}

/** Sanitize only rendered copies; the editable/exported EPUB source stays unchanged. */
export function sanitizeEpubMarkup(
  source: string,
  wholeDocument = false,
): string {
  const { source: slotted, replace } = slotStyleBlocks(source);
  const sanitized = DOMPurify.sanitize(slotted, {
    WHOLE_DOCUMENT: wholeDocument,
    ADD_TAGS: ["style", "link"],
    ADD_ATTR: ["epub:type", "xmlns", "xmlns:epub", "xlink:href"],
    FORBID_TAGS: [
      "script",
      "iframe",
      "object",
      "embed",
      "base",
      "meta",
      "form",
      "input",
      "button",
      "textarea",
      "select",
      "option",
      "foreignObject",
    ],
    FORBID_ATTR: ["nonce", "srcdoc", "autofocus", "formaction"],
    ALLOWED_URI_REGEXP:
      // 末尾字符组里的 - 必须转义：写成 .-: 是「. 到 :」的区间，把 / 和数字也排除了，
      // chapter1.xhtml、Images/a.png 这类相对路径会被当成非法地址删掉
      /^(?:(?:https?|blob|asset|tauri):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  });
  return replace(sanitized);
}

export function safeEpubDocument(source: string): Document {
  return new DOMParser().parseFromString(
    sanitizeEpubMarkup(source, true),
    "text/html",
  );
}

export function safeEpubPreview(source: string, styleNonce = ""): string {
  const doc = safeEpubDocument(source);
  // Styles retain EPUB layout under Tauri CSP; scripts never receive application trust.
  if (styleNonce) {
    doc
      .querySelectorAll("style")
      .forEach((style) => style.setAttribute("nonce", styleNonce));
  }
  return doc.documentElement.outerHTML;
}

/** Parent-owned listeners work even when the preview sandbox forbids every script. */
export function bindEpubFootnotes(doc: Document): () => void {
  const handler = (event: Event) => {
    const trigger = (event.target as Element | null)?.closest?.("a");
    if (!trigger) return;
    if (trigger.classList.contains("duokan-footnote-back")) {
      event.preventDefault();
      event.stopPropagation();
      trigger.closest(".tepub-footnote-backdrop")?.remove();
      return;
    }
    const type = trigger.getAttribute("epub:type") || "";
    if (
      trigger.getAttribute("role") !== "doc-noteref" &&
      !trigger.classList.contains("duokan-footnote") &&
      !type.split(/\s+/).includes("noteref")
    )
      return;
    const href = trigger.getAttribute("href") || "";
    if (!href.startsWith("#")) return;
    let id;
    try {
      id = decodeURIComponent(href.slice(1));
    } catch {
      return;
    }
    const note = doc.getElementById(id);
    if (!note) return;
    event.preventDefault();
    event.stopPropagation();
    doc.querySelector(".tepub-footnote-backdrop")?.remove();
    const backdrop = doc.createElement("div");
    backdrop.className = "tepub-footnote-backdrop";
    const popup = doc.createElement("div");
    popup.className = "tepub-footnote-dialog";
    popup.innerHTML = sanitizeEpubMarkup(note.innerHTML);
    backdrop.appendChild(popup);
    backdrop.addEventListener("click", (closeEvent) => {
      if (closeEvent.target === backdrop) backdrop.remove();
    });
    doc.body.appendChild(backdrop);
  };
  doc.addEventListener("click", handler, true);
  return () => doc.removeEventListener("click", handler, true);
}

/**
 * Tauri 给 CSP 带了 nonce，'unsafe-inline' 因此失效：书页文档里新建的 style 元素
 * 不带 nonce 会被直接拦下。凡是往书页里注入样式的地方都要用这个值。
 */
export function currentStyleNonce(root: Document = document): string {
  const owner = root.querySelector(
    "style[nonce], script[nonce]",
  ) as HTMLElement | null;
  return owner?.nonce || owner?.getAttribute("nonce") || "";
}

/** 往书页文档里加一段样式；同 id 已存在时只更新文本。 */
export function upsertBookStyle(doc: Document, id: string, css: string): void {
  let style = doc.getElementById(id) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement("style");
    style.id = id;
    const nonce = currentStyleNonce();
    if (nonce) {
      style.setAttribute("nonce", nonce);
      style.nonce = nonce;
    }
    style.textContent = css;
    (doc.head ?? doc.documentElement).appendChild(style);
    return;
  }
  if (style.textContent !== css) style.textContent = css;
}
