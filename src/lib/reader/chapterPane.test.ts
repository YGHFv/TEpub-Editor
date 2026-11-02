// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { classifyPaneClick, themeTextPins } from "./chapterPane";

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

describe("classifyPaneClick", () => {
  const build = (html: string) => {
    const doc = document.implementation.createHTMLDocument("t");
    doc.body.innerHTML = html;
    return doc;
  };

  it("routes a normal link to the link handler", () => {
    const doc = build(`<p><a id="a" href="ch2.xhtml#x">go</a></p>`);
    const result = classifyPaneClick(doc.getElementById("a"));
    expect(result.kind).toBe("link");
    expect(result.anchor?.getAttribute("href")).toBe("ch2.xhtml#x");
  });

  it("treats clicks on text or blank space as a tap", () => {
    const doc = build(`<p id="p">正文</p>`);
    expect(classifyPaneClick(doc.getElementById("p")).kind).toBe("tap");
    expect(classifyPaneClick(doc.body).kind).toBe("tap");
    expect(classifyPaneClick(null).kind).toBe("tap");
  });

  it("keeps clicks inside the footnote popup away from the link handler", () => {
    const doc = build(
      `<div class="tepub-footnote-backdrop"><div class="tepub-footnote-dialog"><a id="fa" href="ch9.xhtml">回</a></div></div>`,
    );
    const result = classifyPaneClick(doc.getElementById("fa"));
    // 弹层里的链接必须走 footnote-ui：否则 iframe 会自己导航走、整章丢失
    expect(result.kind).toBe("footnote-ui");
    expect(result.anchor).not.toBeNull();
  });

  it("does not treat an anchor without href as a link", () => {
    const doc = build(`<a id="a" name="mark">锚</a>`);
    expect(classifyPaneClick(doc.getElementById("a")).kind).toBe("tap");
  });
});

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
