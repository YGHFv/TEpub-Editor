// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  bindEpubFootnotes,
  safeEpubDocument,
  safeEpubPreview,
  sanitizeEpubMarkup,
} from "./safeContent";

describe("EPUB render isolation", () => {
  it("removes scripts, nonce authorization, event handlers and active embeds", () => {
    const doc = safeEpubDocument(`<html><head><base href="https://invalid/">
      <script nonce="trusted">parent.pwned=true</script><meta http-equiv="refresh" content="0">
      </head><body onload="alert(1)"><img src="blob:cover" onerror="alert(1)">
      <a href="java&#10;script:alert(1)">bad</a><iframe srcdoc="<script>x</script>"></iframe>
      <object data="data:text/html,bad"></object></body></html>`);
    expect(doc.querySelector("script,iframe,object,base,meta")).toBeNull();
    expect(doc.body.hasAttribute("onload")).toBe(false);
    expect(doc.querySelector("img")?.hasAttribute("onerror")).toBe(false);
    expect(doc.querySelector("a")?.hasAttribute("href")).toBe(false);
    expect(doc.querySelector("[nonce]")).toBeNull();
  });

  it("preserves book CSS, images, fonts, SVG covers, ids and footnote semantics", () => {
    const doc =
      safeEpubDocument(`<html><head><link rel="stylesheet" href="../Styles/book.css">
      <style>@font-face{font-family:Book;src:url(blob:font)} p{color:red}</style></head>
      <body class="book" style="background-image:url(blob:background)">
      <p id="chapter" style="text-align:center">Text</p><img src="asset://localhost/cover.jpg">
      <svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="blob:cover"/></svg>
      <a href="#note" epub:type="noteref">1</a><aside id="note" epub:type="footnote">Note</aside></body></html>`);
    expect(doc.querySelector("link")?.getAttribute("href")).toBe(
      "../Styles/book.css",
    );
    expect(doc.querySelector("style")?.textContent).toContain("@font-face");
    expect(doc.getElementById("chapter")?.getAttribute("style")).toBe(
      "text-align:center",
    );
    expect(doc.querySelector("image")?.getAttribute("xlink:href")).toBe(
      "blob:cover",
    );
    expect(doc.querySelector("a")?.getAttribute("epub:type")).toBe("noteref");
    expect(doc.body.className).toBe("book");
  });

  it("opens and dismisses footnotes without any iframe script", () => {
    const doc = safeEpubDocument(`<a href="#note" epub:type="noteref">1</a>
      <aside id="note"><b>Footnote</b><img src="blob:image"></aside>`);
    const unbind = bindEpubFootnotes(doc);
    doc
      .querySelector("a")!
      .dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    expect(doc.querySelector(".tepub-footnote-dialog b")?.textContent).toBe(
      "Footnote",
    );
    doc
      .querySelector(".tepub-footnote-backdrop")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(doc.querySelector(".tepub-footnote-backdrop")).toBeNull();
    unbind();
  });

  it("rejects malformed fragments and does not modify the editable source", () => {
    const source = `<p onclick="unsafe()">Original</p>`;
    expect(sanitizeEpubMarkup(source)).toBe("<p>Original</p>");
    expect(source).toContain("onclick");
    const doc = safeEpubDocument(`<a href="#%ZZ" role="doc-noteref">1</a>`);
    bindEpubFootnotes(doc);
    expect(() => doc.querySelector("a")!.click()).not.toThrow();
  });

  it("authorizes only sanitized styles so native CSP does not break book layout", () => {
    const preview = safeEpubPreview(
      `<style nonce="untrusted">p{color:red}</style>
      <script nonce="untrusted">bad()</script><p nonce="untrusted">Text</p>`,
      "trusted-style",
    );
    const doc = new DOMParser().parseFromString(preview, "text/html");
    expect(doc.querySelector("style")?.getAttribute("nonce")).toBe(
      "trusted-style",
    );
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelector("p")?.hasAttribute("nonce")).toBe(false);
  });

  it("keeps relative links and images, rejects dangerous schemes", () => {
    const doc = safeEpubDocument(`<img src="Images/a.png"><img src="cover1.png">
      <a href="chapter1.xhtml#note">ok</a><a href="Text/c2.xhtml">ok</a>
      <a href="javascript:bad()">x</a><a href="vbscript:bad()">x</a><a href="file:///c:/x">x</a>`);
    const imgs = doc.querySelectorAll("img");
    expect(imgs[0].getAttribute("src")).toBe("Images/a.png");
    expect(imgs[1].getAttribute("src")).toBe("cover1.png");
    const links = doc.querySelectorAll("a");
    expect(links[0].getAttribute("href")).toBe("chapter1.xhtml#note");
    expect(links[1].getAttribute("href")).toBe("Text/c2.xhtml");
    for (const index of [2, 3, 4]) {
      expect(links[index].hasAttribute("href")).toBe(false);
    }
  });

  it("keeps style blocks wrapped in CDATA or comments, but not embedded markup", () => {
    const styles = (source: string) =>
      safeEpubDocument(source).querySelector("style")?.textContent ?? null;
    expect(styles("<style><![CDATA[ p{color:red} ]]></style>")).toContain(
      "p{color:red}",
    );
    expect(styles("<style><!-- p{color:blue} --></style>")).toContain(
      "p{color:blue}",
    );
    expect(styles("<style>p{}</style><img src=x onerror=bad()>")).not.toContain(
      "onerror",
    );
    expect(styles("<style></style><script>bad()</script>")).toBe("");
  });

  it("keeps a style block whose CSS contains angle brackets DOMPurify would flag", () => {
    const styles = (source: string) =>
      safeEpubDocument(source).querySelector("style")?.textContent ?? null;
    // CSS 注释里提到标签名
    expect(styles("<style>/* <h1> 标题 */ p{color:red}</style>")).toContain(
      "p{color:red}",
    );
    // content 字符串里带标签样文本
    expect(
      styles(`<style>p::before{content:"<b>"}</style>`),
    ).toContain("content:");
    // 内联 SVG data URL（装饰项目符号常见写法）
    const svg =
      styles(`<style>li{background:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>")}</style>`);
    expect(svg).toContain("data:image/svg+xml");
    // 多个 style 块各写回各自的内容（不串位）
    const doc = safeEpubDocument(
      `<style>/* <a> */ .one{color:red}</style><style>/* <b> */ .two{color:blue}</style>`,
    );
    const all = [...doc.querySelectorAll("style")].map((s) => s.textContent);
    expect(all[0]).toContain(".one");
    expect(all[1]).toContain(".two");
  });

  it("preserves inline image data but rejects data-document navigation", () => {
    const doc = safeEpubDocument(`<img src="data:image/png;base64,iVBORw0KGgo=">
      <a href="data:text/html,<script>bad()</script>">bad</a>`);
    expect(doc.querySelector("img")?.getAttribute("src")).toContain(
      "data:image/png",
    );
    expect(doc.querySelector("a")?.hasAttribute("href")).toBe(false);
  });
});
