// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyPaperTheme } from "./epubPaperTheme";

function makeDoc(style: string, body: string) {
  return new DOMParser().parseFromString(
    `<!doctype html><html><head><style>${style}</style></head><body>${body}</body></html>`,
    "text/html",
  );
}

/** DOMParser 的文档没有 defaultView，放进 iframe 才能量计算样式 */
function mount(style: string, body: string) {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(makeDoc(style, body).documentElement.outerHTML);
  doc.close();
  return doc;
}

const injected = (doc: Document) =>
  doc.getElementById("tepub-paper-theme")?.textContent ?? "";

describe("applyPaperTheme", () => {
  it("adds nothing to the light theme and removes earlier overrides", () => {
    const doc = mount("", "<p>x</p>");
    applyPaperTheme(doc, true);
    expect(injected(doc)).not.toBe("");
    applyPaperTheme(doc, false);
    expect(doc.getElementById("tepub-paper-theme")).toBeNull();
  });

  it("lightens black paragraph text set directly by the book", () => {
    const doc = mount(
      "body{background:#fff} p{color:#000} p.note{color:rgb(200,30,30)}",
      '<p>正文</p><p class="note">彩色</p>',
    );
    applyPaperTheme(doc, true);
    expect(injected(doc)).toContain("p { color:");
    expect(injected(doc)).not.toContain("p.note");
  });

  it("lightens black headings too, not just paragraphs", () => {
    const doc = mount("body{background:#fff} h1{color:#000}", "<h1>标题</h1>");
    applyPaperTheme(doc, true);
    expect(injected(doc)).toContain("h1 { color:");
  });

  it("leaves a book that is already dark alone", () => {
    const doc = mount(
      "body{background:#101010;color:#ddd} p{color:#333}",
      "<p>x</p>",
    );
    applyPaperTheme(doc, true);
    expect(injected(doc)).not.toContain("p {");
    expect(injected(doc)).not.toContain("background-color");
  });

  it("gives the same result when applied twice", () => {
    const doc = mount("body{background:#fff} p{color:#000}", "<p>x</p>");
    applyPaperTheme(doc, true);
    const first = injected(doc);
    applyPaperTheme(doc, true);
    expect(injected(doc)).toBe(first);
  });
});
