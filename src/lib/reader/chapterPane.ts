/**
 * 一章书页：一个 sandbox iframe，加上它和阅读器之间的事件桥。
 *
 * 不给 allow-scripts：书里的脚本一律不跑，父页面挂的监听器照常工作，
 * 和 EPUB 编辑器预览同一个隔离方式。
 */
import { neutralTextSelectors } from "../epubPaperTheme";
import { bindEpubFootnotes } from "../epubEditor/safeContent";
import { activateInlineStyles } from "./chapterDocument";

export interface BookEvents {
  /** 点到书内或书外的链接（脚注已由弹层处理） */
  onLink(href: string, chapter: number): void;
  /** 点到正文空白或文字，x 是相对书页宽度的比例 */
  onTap(xRatio: number): void;
  onKey(event: KeyboardEvent): void;
  onWheel(event: WheelEvent): void;
  /** 用户碰了书页：之后重排不再强制回到刚跳转到的位置 */
  onInteract(): void;
  /** 点击处理之前调用：脚注弹层要在这里拿到当前可见区域 */
  onBeforeClick(doc: Document, iframe: HTMLIFrameElement): void;
}

const FOOTNOTE_UI = ".tepub-footnote-backdrop, .tepub-footnote-dialog";

/**
 * 书页点击分流：决定交给谁处理。抽成纯函数便于单测 —— 这几条分支出错的后果
 * 都很实在（脚注弹层里的链接让 iframe 自己跳走、点链接却当成了翻页）。
 * - "footnote-ui"：点在脚注弹层里，不处理链接，但要 preventDefault 挡住 iframe 导航
 * - "link"：普通书内/书外链接，交给 onLink
 * - "tap"：空白或正文，交给 onTap（按 x 比例判定左右翻页 / 中间出工具栏）
 */
export function classifyPaneClick(
  target: Element | null,
): { kind: "footnote-ui" | "link" | "tap"; anchor: Element | null } {
  const anchor = target?.closest?.("a") ?? null;
  if (target?.closest?.(FOOTNOTE_UI)) return { kind: "footnote-ui", anchor };
  if (anchor?.getAttribute("href")) return { kind: "link", anchor };
  return { kind: "tap", anchor };
}

export class ChapterPane {
  readonly iframe: HTMLIFrameElement;
  chapter = -1;
  private unbind: (() => void) | null = null;

  constructor(
    host: HTMLElement,
    private readonly events: BookEvents,
    before: Element | null = null,
  ) {
    this.iframe = host.ownerDocument.createElement("iframe");
    this.iframe.className = "rd-chapter-frame";
    this.iframe.title = "chapter";
    this.iframe.setAttribute("sandbox", "allow-same-origin");
    host.insertBefore(this.iframe, before);
  }

  get doc(): Document | null {
    return this.iframe.contentDocument;
  }

  /** 载入一章；resolve 时文档已解析完、样式属性已恢复、事件已绑定 */
  load(html: string, chapter: number): Promise<Document> {
    return new Promise((resolve, reject) => {
      this.unbind?.();
      this.unbind = null;
      this.chapter = chapter;
      this.iframe.addEventListener(
        "load",
        () => {
          const doc = this.iframe.contentDocument;
          if (!doc) {
            reject(new Error("章节文档不可访问"));
            return;
          }
          activateInlineStyles(doc);
          this.bind(doc);
          resolve(doc);
        },
        { once: true },
      );
      this.iframe.srcdoc = html;
    });
  }

  private bind(doc: Document) {
    // 要排在脚注监听器前面：都在捕获阶段，按注册顺序执行
    const beforeClick = () => this.events.onBeforeClick(doc, this.iframe);
    doc.addEventListener("click", beforeClick, true);
    const unbindFootnotes = bindEpubFootnotes(doc);
    const onClick = (event: MouseEvent) => {
      const { kind, anchor } = classifyPaneClick(event.target as Element | null);
      if (kind === "footnote-ui") {
        // 弹层里的普通链接不处理，但不能让 iframe 自己跳走
        if (anchor) event.preventDefault();
        return;
      }
      if (kind === "link") {
        event.preventDefault();
        this.events.onLink(anchor!.getAttribute("href")!, this.chapter);
        return;
      }
      const width = doc.documentElement.clientWidth || 1;
      this.events.onTap(event.clientX / width);
    };
    const onKey = (event: KeyboardEvent) => this.events.onKey(event);
    const onWheel = (event: WheelEvent) => this.events.onWheel(event);
    const onMenu = (event: Event) => event.preventDefault();
    const onInteract = () => this.events.onInteract();
    doc.addEventListener("pointerdown", onInteract);
    doc.addEventListener("touchstart", onInteract, { passive: true });
    doc.addEventListener("click", onClick);
    doc.addEventListener("keydown", onKey);
    doc.addEventListener("wheel", onWheel, { passive: false });
    doc.addEventListener("contextmenu", onMenu);
    this.unbind = () => {
      unbindFootnotes();
      doc.removeEventListener("click", beforeClick, true);
      doc.removeEventListener("pointerdown", onInteract);
      doc.removeEventListener("touchstart", onInteract);
      doc.removeEventListener("click", onClick);
      doc.removeEventListener("keydown", onKey);
      doc.removeEventListener("wheel", onWheel);
      doc.removeEventListener("contextmenu", onMenu);
    };
  }

  destroy() {
    this.unbind?.();
    this.unbind = null;
    this.iframe.remove();
  }
}

/**
 * 书用自己的选择器定的字色，优先级可能比主题规则高（p.zw{color:#000}、.wrap p{color:#000}），
 * 主题的字色设置就不起作用，暗夜主题下还是黑字压黑底。段落和列表项里的黑白灰一律换成
 * 主题字色；其它元素（标题、div）只有和底色撞了才换，书给标题定的深灰不用动。
 * 主题规则里段落字色不带 !important，量到的正是书定的颜色。
 */
export function themeTextPins(
  doc: Document,
  color: string,
  darkTheme: boolean,
): string {
  if (!doc.body) return "";
  const selectors = neutralTextSelectors(
    doc.body,
    (luminance, element) =>
      element.matches("p, li") ||
      (darkTheme ? luminance < 0.42 : luminance > 0.8),
  );
  return selectors.length
    ? `${selectors.join(", ")} { color: ${color} !important; }`
    : "";
}

/** 图片和字体晚到都会改变排版，只要内容有变就回调 */
export function watchContentChanges(
  doc: Document,
  onChange: () => void,
): () => void {
  const view = doc.defaultView;
  const onLoad = () => onChange();
  doc.addEventListener("load", onLoad, true);
  view?.addEventListener("load", onLoad);
  doc.fonts?.addEventListener?.("loadingdone", onLoad);
  void doc.fonts?.ready?.then(onLoad);
  return () => {
    doc.removeEventListener("load", onLoad, true);
    view?.removeEventListener("load", onLoad);
    doc.fonts?.removeEventListener?.("loadingdone", onLoad);
  };
}

/**
 * 当前屏第一段可见文字，书签预览用。
 * 滚动模式的 iframe 和章节一样高，top 传已经滚过去的高度。
 */
export function firstVisibleText(
  doc: Document,
  top = 0,
  maxLength = 60,
): string {
  const view = doc.defaultView;
  const width = view?.innerWidth ?? 0;
  const height = view?.innerHeight ?? 0;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.nodeValue || "").trim();
    if (!text) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const visible =
      rect.right > 0 &&
      rect.left < width &&
      rect.bottom > top &&
      rect.top < height;
    if (visible) return text.replace(/\s+/g, " ").slice(0, maxLength);
  }
  return "";
}
