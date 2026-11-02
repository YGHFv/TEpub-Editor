// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { themeTextPins } from "./chapterPane";

/** DOMParser 的文档没有 defaultView，放进 iframe 才能量计算样式 */
function mount(style: string, body: string) {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(
    `<!doctype html><html><head><style>${style}</style></head><body>${body}</body></html>`,
  );
  doc.close();
  return doc;
}

describe("themeTextPins", () => {
  it("replaces neutral paragraph colors so the text color setting applies", () => {
    const doc = mount(
      "p.zw{color:#000} li{color:#333}",
      '<p class="zw">a</p><ul><li>b</li></ul>',
    );
    const css = themeTextPins(doc, "#123456", false);
    expect(css).toContain("p.zw");
    expect(css).toContain("li");
    expect(css).toContain("color: #123456 !important");
  });

  it("keeps colors the book marked on purpose", () => {
    const doc = mount("p.red{color:rgb(200,30,30)}", '<p class="red">a</p>');
    expect(themeTextPins(doc, "#123456", true)).toBe("");
  });

  it("only touches other elements when they clash with the background", () => {
    const style = "h1{color:#000} h2{color:#fff}";
    const body = "<h1>a</h1><h2>b</h2>";
    const dark = themeTextPins(mount(style, body), "#eee", true);
    expect(dark).toContain("h1");
    expect(dark).not.toContain("h2");
    const light = themeTextPins(mount(style, body), "#222", false);
    expect(light).toContain("h2");
    expect(light).not.toContain("h1");
  });

  it("copes with class names that need escaping", () => {
    const doc = mount("p{color:#000}", '<p class="a:b">x</p>');
    expect(themeTextPins(doc, "#222", false)).toContain("p.a\\:b");
  });
});
