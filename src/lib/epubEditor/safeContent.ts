import DOMPurify from "dompurify";

const STYLE_BLOCK_RE = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;
const STYLE_MARKUP_RE = /<!\[CDATA\[|\]\]>|<!--|-->/g;

/**
 * XHTML 书的 style 块常包 CDATA 或 HTML 注释。DOMPurify 见到 style 里有标记样的文本
 * 会删掉整个元素，整章样式就没了。这些标记在 CSS 里本来就没有含义，清洗前摘掉；
 * 其它标记样的文本留给 DOMPurify 判断。
 */
function stripStyleMarkup(source: string): string {
  return source.replace(
    STYLE_BLOCK_RE,
    (_match, open, css, close) =>
      `${open}${css.replace(STYLE_MARKUP_RE, "")}${close}`,
  );
}

/** Sanitize only rendered copies; the editable/exported EPUB source stays unchanged. */
export function sanitizeEpubMarkup(
  source: string,
  wholeDocument = false,
): string {
  return DOMPurify.sanitize(stripStyleMarkup(source), {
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
