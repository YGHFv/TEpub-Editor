import {
  HighlightStyle,
  defaultHighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language";
import { Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/**
 * 代码编辑器（XHTML / CSS / XML）的语法高亮。
 *
 * basicSetup 自带的 defaultHighlightStyle 是一套高饱和的写死色（字符串 #a11 正红、
 * 标签名 #085 翠绿、关键字 #708 洋红），而且不分深浅主题 —— 深色下 #a11 压在
 * 深底上几乎看不清。这里沿用它的 tag 划分，只把颜色换成 app.css 里低彩度、
 * 同一明度带的 --syntax-* token，深浅主题自动切换。
 *
 * 不直接 import @lezer/highlight 的 tags：它只是 @codemirror/language 的
 * 传递依赖，pnpm 不会把它提升到项目根，源码里引用会解析失败。
 * 按原色值映射；CodeMirror 以后若改了默认色，没映射到的统一落到 text-soft，
 * 不会冒出一个刺眼的颜色。
 */
const TOKEN_FOR_DEFAULT_COLOR: Record<string, string> = {
  "#404740": "var(--syntax-meta)", // meta：<!DOCTYPE>、<?xml ?>
  "#708": "var(--syntax-keyword)", // keyword：@media、!important
  "#219": "var(--syntax-number)", // atom / bool / url
  "#164": "var(--syntax-number)", // literal：数字、单位
  "#a11": "var(--syntax-string)", // string：属性值、CSS 字符串
  "#e40": "var(--syntax-string)", // regexp / escape
  "#00f": "var(--syntax-tag)", // definition(variableName)
  "#30a": "var(--syntax-tag)", // local(variableName)
  "#085": "var(--syntax-tag)", // typeName：HTML 标签名、CSS 元素选择器
  "#167": "var(--syntax-tag)", // className：CSS 类选择器
  "#256": "var(--syntax-keyword)", // special(variableName) / macroName
  "#00c": "var(--syntax-attr)", // definition(propertyName)
  "#940": "var(--syntax-comment)", // comment
  "#f00": "var(--color-danger)", // invalid
};

const tepubHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) =>
    typeof spec.color === "string"
      ? {
          ...spec,
          color:
            TOKEN_FOR_DEFAULT_COLOR[spec.color] ?? "var(--color-text-soft)",
        }
      : spec,
  ),
);

/**
 * 编辑器外观里与配色有关、但 basicSetup 写死成亮色的部分：
 * 当前行淡青、查找命中亮黄/橙、括号匹配青绿、面板 #f5f5f5、提示框 #bbb 边框等。
 * 统一收回到 token；尺寸、字体、滚动条这些仍由各编辑器自己的 theme 管。
 */
const tepubEditorChrome = EditorView.theme({
  ".cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--color-text) 4%, transparent)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "color-mix(in srgb, var(--color-text) 6%, transparent)",
    color: "var(--color-text-soft)",
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--color-match)",
    outline:
      "1px solid color-mix(in srgb, var(--color-warning) 45%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor:
      "color-mix(in srgb, var(--color-warning) 42%, transparent)",
  },
  ".cm-selectionMatch": {
    backgroundColor: "color-mix(in srgb, var(--color-accent) 14%, transparent)",
  },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "color-mix(in srgb, var(--color-accent) 22%, transparent)",
    outline: "none",
  },
  "&.cm-focused .cm-nonmatchingBracket": {
    backgroundColor: "color-mix(in srgb, var(--color-danger) 22%, transparent)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--color-text)",
  },
  ".cm-content": {
    caretColor: "var(--color-text)",
  },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--color-surface-soft)",
    border: "1px solid var(--color-border)",
    color: "var(--color-muted)",
  },
  ".cm-panels": {
    backgroundColor: "var(--color-surface-soft)",
    color: "var(--color-text)",
  },
  ".cm-panels.cm-panels-top": {
    borderBottom: "1px solid var(--color-border)",
  },
  ".cm-panels.cm-panels-bottom": {
    borderTop: "1px solid var(--color-border)",
  },
  ".cm-textfield": {
    backgroundColor: "var(--color-surface)",
    border: "1px solid var(--color-border)",
    color: "var(--color-text)",
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--color-surface)",
    border: "1px solid var(--color-border)",
    color: "var(--color-text-soft)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--color-surface)",
    border: "1px solid var(--color-border)",
    color: "var(--color-text)",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--color-accent-soft)",
    color: "var(--color-accent-deep)",
  },
  ".cm-specialChar": {
    color: "var(--color-danger)",
  },
  ".cm-trailingSpace": {
    backgroundColor: "color-mix(in srgb, var(--color-danger) 18%, transparent)",
  },
});

/**
 * 三个 CodeMirror 编辑器（EPUB 的 XHTML/CSS、桌面版 TXT、网页版 TXT）共用的配色扩展。
 * syntaxHighlighting 非 fallback：注册后 basicSetup 里那份 fallback 默认样式
 * 整体失效，不会两套颜色叠加。
 * 外观放低优先级：只盖过 basicSetup 的默认主题（lowest），不能盖过各编辑器自己的
 * 主题，否则当前行底色会压住章节标题行，TXT 编辑器的强调色光标也会被改掉。
 */
export const tepubEditorColors = [
  syntaxHighlighting(tepubHighlightStyle),
  Prec.low(tepubEditorChrome),
];
