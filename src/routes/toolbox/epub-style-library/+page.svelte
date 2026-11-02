<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { get } from "svelte/store";
    import CustomSelect from "$lib/CustomSelect.svelte";
    import {
        loadAppSettings,
        resolveUiTheme,
        THEME_RESOLVED_EVENT,
    } from "$lib/appSettings";
    import { phoneDevice } from "$lib/clientProfile";
    import { PAPER_DARK_BG, PAPER_DARK_TEXT } from "$lib/epubPaperTheme";
    import {
        EPUB_HEADER_STYLES,
        EPUB_HEADER_PREVIEW_TITLE_CSS,
        EPUB_ILLUSTRATION_STYLES,
        EPUB_STYLE_INTERFACE,
        EPUB_STYLE_INTERFACE_NOTES,
        EPUB_TITLE_STYLES,
        EPUB_TRANSITION_STYLES,
        type EpubStyleKind,
        type EpubStyleModule,
        type EpubTitleLayout,
    } from "$lib/epubStyleLibrary";
    import { EPUB_STYLE_LIBRARY_KEY as STORAGE_KEY } from "$lib/storageKeys";
    import { tabIdFor } from "$lib/secondaryTabs";
    import {
        registerKeepAliveGuard,
        unregisterKeepAliveGuard,
    } from "$lib/keepAlive/dirtyGuard";
    import { viewUrl } from "$lib/keepAlive/viewState";
    import { t } from "$lib/i18n.svelte";

    type ViewMode = EpubStyleKind | "interface";
    type PanelMode = "browse" | "create";
    type TitleInputMode = "parts" | "full";
    type TransitionDraftMode = "text" | "css" | "image";
    type HeaderDraft = {
        fileName: string;
        sampleDataUrl: string;
        width: number;
        height: number;
        originalWidth: number;
        originalHeight: number;
    };

    const HEADER_TEMPLATE_LONG_EDGE = 1080;
    const DEFAULT_HEADER_TITLE_STYLE_ID = "title-purple-red-emphasis";
    const FIXED_HEADER_PREVIEW_URL = new URL(
        "../../../lib/assets/epub-style-library/fixed-preview-header.png",
        import.meta.url,
    ).href;
    const DEFAULT_CONTENT_PREVIEW_URL =
        EPUB_ILLUSTRATION_STYLES[0]?.previewHtml.match(
            /<img\b[^>]*\bsrc="([^"]+)"/i,
        )?.[1] || "";
    const SAFE_CLASS_NAMES = new Set([
        "te-book-body",
        "te-chapter-page",
        "te-chapter-page--no-image",
        "te-volume-page",
        "te-volume-page--no-image",
        "te-intro-page",
        "te-header-figure",
        "te-header-image",
        "te-header-caption",
        "te-intro-title",
        "te-volume-title",
        "te-volume-subtitle",
        "te-chapter-title",
        "te-chapter-number",
        "te-chapter-name",
        "te-paragraph",
        "te-divider-line",
    ]);
    const TITLE_STYLE_CLASS_NAMES = new Set([
        "te-book-body",
        "te-chapter-page",
        "te-chapter-page--no-image",
        "te-chapter-title",
        "te-chapter-number",
        "te-chapter-name",
    ]);

    let viewMode: ViewMode = "header";
    let panelMode: PanelMode = "browse";
    let selectedStyleId = EPUB_HEADER_STYLES[0]?.id || "";
    let savedStyles: EpubStyleModule[] = [];

    /** 本页在保活标签表里的 id（用本视图自己的地址，见 lib/keepAlive/viewState） */
    const ownTabId = tabIdFor(viewUrl().pathname, viewUrl().search);
    let copyMessage = "";
    /** 每次主题变更自增，用来驱动 isDarkTheme 重新求值 */
    let themeRevision = 0;
    let isDarkTheme = false;
    let disposeThemeListeners: (() => void) | null = null;

    let headerInput: HTMLInputElement | null = null;
    let headerName = "";
    let headerTitleStyleId = DEFAULT_HEADER_TITLE_STYLE_ID;
    let headerDraft: HeaderDraft | null = null;
    let headerMessage = "";

    let titleName = "";
    let titleInputMode: TitleInputMode = "parts";
    let titleLayout: EpubTitleLayout = "split";
    let titleNumberCss =
        'font-family: "llf", "黑体", sans-serif;\nfont-weight: 900;\nfont-size: 0.8em;\ncolor: #413245;\nline-height: 1.3;';
    let titleNameCss =
        'font-family: "llf", "黑体", sans-serif;\nfont-size: 1.2em;\nfont-weight: 900;\ncolor: #c2181e;';
    let titleFullCss = `.te-chapter-title {
  font-family: "llf", "黑体", sans-serif;
  text-align: center;
  font-weight: 900;
  font-size: 0.8em;
  margin: 1em 0 3em;
  color: #413245;
  line-height: 1.3;
  text-indent: 0;
  duokan-text-indent: 0;
}

.te-chapter-number {
  display: block;
  color: #413245;
}

.te-chapter-name {
  display: block;
  font-family: "llf", "黑体", sans-serif;
  font-size: 1.2em;
  font-weight: 900;
  color: #c2181e;
}`;
    let titleMessage = "";
    let contentInput: HTMLInputElement | null = null;
    let contentName = "";
    let contentCss = "";
    let contentMarkup = "";
    let contentPreviewDataUrl = "";
    let contentPreviewFileName = "";
    let contentMessage = "";
    let transitionDraftMode: TransitionDraftMode = "text";
    let selectedPreviewDoc = "";
    let draftStyle: EpubStyleModule | null = null;
    let draftPreviewDoc = "";

    $: {
        void themeRevision;
        isDarkTheme = resolveDarkTheme();
    }
    $: headerStyles = [
        ...EPUB_HEADER_STYLES,
        ...savedStyles.filter((style) => style.kind === "header"),
    ];
    $: titleStyles = [
        ...EPUB_TITLE_STYLES,
        ...savedStyles.filter(
            (style) =>
                style.kind === "title" && style.target === "chapter-title",
        ),
    ];
    $: illustrationStyles = [
        ...EPUB_ILLUSTRATION_STYLES,
        ...savedStyles.filter((style) => style.kind === "illustration"),
    ];
    $: transitionStyles = [
        ...EPUB_TRANSITION_STYLES,
        ...savedStyles.filter((style) => style.kind === "transition"),
    ];
    $: currentStyles =
        viewMode === "title"
            ? titleStyles
            : viewMode === "illustration"
              ? illustrationStyles
              : viewMode === "transition"
                ? transitionStyles
                : headerStyles;
    $: if (
        viewMode !== "interface" &&
        panelMode === "browse" &&
        !currentStyles.some((style) => style.id === selectedStyleId)
    ) {
        selectedStyleId = currentStyles[0]?.id || "";
    }
    $: selectedStyle =
        currentStyles.find((style) => style.id === selectedStyleId) ||
        currentStyles[0];
    $: titleCssError = validateTitleCssOnly();
    $: contentStyleError = validateContentStyle(false);
    $: titleStyleOptions = titleStyles.map((style) => ({
        value: style.id,
        label: t(style.name),
        meta:
            style.sourceKind === "saved" ? t("自定义") : t("内置"),
    }));
    $: {
        void titleStyles;
        void savedStyles;
        void isDarkTheme;
        selectedPreviewDoc = selectedStyle
            ? buildPreviewDoc(selectedStyle)
            : "";
    }
    $: {
        void viewMode;
        void headerDraft;
        void headerName;
        void headerTitleStyleId;
        void titleCssError;
        void titleName;
        void titleInputMode;
        void titleLayout;
        void titleNumberCss;
        void titleNameCss;
        void titleFullCss;
        void contentName;
        void contentCss;
        void contentMarkup;
        void contentPreviewDataUrl;
        void transitionDraftMode;
        draftStyle = buildDraftStyle();
    }
    $: {
        void titleStyles;
        void isDarkTheme;
        draftPreviewDoc = draftStyle ? buildPreviewDoc(draftStyle) : "";
    }
    $: interfaceRows = Object.entries(EPUB_STYLE_INTERFACE).map(
        ([slot, selector]) => ({
            slot,
            selector,
            note:
                EPUB_STYLE_INTERFACE_NOTES[
                    slot as keyof typeof EPUB_STYLE_INTERFACE
                ] || "",
        }),
    );

    onMount(() => {
        // 正在编辑的样式只存在内存里，没有草稿：
        //   - 头图样板是一整张 dataURL 图 + 规范化后的尺寸，重新导入要重选文件
        //   - 新建面板里的 CSS/HTML 输入框，切走就回到默认值
        //
        // 判据只看「还在新建面板里」。以前还加了 `Boolean(headerDraft)` ——
        // 而 headerDraft 在保存成功、点「浏览」之后都不会清空，于是页面一旦
        // 导入过样板就永久否决裁剪，手机 3 条上限名存实亡。
        // 离开新建面板就等于放弃编辑，这一点由 setMode / 「浏览」按钮保证。
        registerKeepAliveGuard(ownTabId, () => panelMode === "create");
        savedStyles = loadSavedStyles();
        // 设置本身变化走 settings 事件；「跟随系统」时偏好字符串不变，
        // 但实际深浅色变了，由 applyTheme 再发 resolved 事件。
        const syncTheme = () => {
            themeRevision += 1;
        };
        window.addEventListener("tepub-settings-updated", syncTheme);
        window.addEventListener(THEME_RESOLVED_EVENT, syncTheme);
        window.addEventListener("storage", syncTheme);
        disposeThemeListeners = () => {
            window.removeEventListener("tepub-settings-updated", syncTheme);
            window.removeEventListener(THEME_RESOLVED_EVENT, syncTheme);
            window.removeEventListener("storage", syncTheme);
        };
    });

    onDestroy(() => {
        unregisterKeepAliveGuard(ownTabId);
        disposeThemeListeners?.();
        disposeThemeListeners = null;
    });

    /**
     * 先按 uiTheme 解析「跟随系统」，dataset.theme 是同一个解析结果的兜底。
     * SSR 首帧按浅色。
     */
    function resolveDarkTheme() {
        if (typeof document === "undefined") return false;
        if (resolveUiTheme(loadAppSettings().uiTheme) === "dark") return true;
        return document.documentElement.dataset.theme === "dark";
    }

    /**
     * 样板是整张 dataURL，真机（手机/平板）上保活页面会被裁掉、留着纯占内存，
     * 所以切分类/点「浏览」时丢掉它。判据必须是「真机」而不是「手机布局」：
     * 电脑浏览器被拖窄到 ≤760px 也走手机布局，但那是台电脑，不该把用户
     * 刚导入、还没保存的样板静默清掉（要重新选文件 + 重新生成）。
     */
    function dropsDraftOnPhone() {
        return get(phoneDevice);
    }

    function setMode(mode: ViewMode) {
        // 点当前已高亮的页签不是「换分类」：真机上手滑点一下自己所在的页签，
        // 样板会被静默丢掉。但也不能什么都不做 —— 桌面同样的点击是「回到
        // 样式清单」，两边语义要一致。所以只回清单，不动 headerDraft。
        if (dropsDraftOnPhone() && mode === viewMode) {
            if (panelMode === "create") panelMode = "browse";
            return;
        }
        viewMode = mode;
        panelMode = "browse";
        // 成功文案要跟样板一起清 —— 否则下次进新建面板时文件行写着「未导入」，
        // 下面还挂着一句「已按长边 1080px 生成遮罩预览」。
        if (dropsDraftOnPhone()) {
            headerDraft = null;
            headerMessage = "";
        }
        if (mode === "header")
            selectedStyleId =
                headerStyles[0]?.id || EPUB_HEADER_STYLES[0]?.id || "";
        if (mode === "title")
            selectedStyleId =
                titleStyles[0]?.id || EPUB_TITLE_STYLES[0]?.id || "";
        if (mode === "illustration")
            selectedStyleId =
                illustrationStyles[0]?.id ||
                EPUB_ILLUSTRATION_STYLES[0]?.id ||
                "";
        if (mode === "transition")
            selectedStyleId =
                transitionStyles[0]?.id || EPUB_TRANSITION_STYLES[0]?.id || "";
    }

    function startCreate(kind: EpubStyleKind) {
        viewMode = kind;
        panelMode = "create";
        copyMessage = "";
        // 上一次保存留下的「已保存到样式库。」会一直挂到下次进新建面板。
        // 真机上样板此时已经被释放，文件行写着「未导入」，两句话自相矛盾；
        // 标题样式那边则是把上一轮的成功文案带进这一轮正在编辑的 CSS 上方。
        // 只在真机清：桌面保留了样板，这条文案与保留的样板是一致的，属于
        // HEAD 既有行为（本文件其它清理点也都按 dropsDraftOnPhone() 门控）。
        if (dropsDraftOnPhone()) {
            if (kind === "header") headerMessage = "";
            if (kind === "title") titleMessage = "";
        }
        if (
            kind === "header" &&
            !titleStyles.some((style) => style.id === headerTitleStyleId)
        ) {
            headerTitleStyleId = titleStyles[0]?.id || "";
        }
        if (kind === "illustration") {
            const template =
                illustrationStyles.find(
                    (style) => style.id === selectedStyleId,
                ) || EPUB_ILLUSTRATION_STYLES[0];
            applyContentTemplate(template);
        }
        if (kind === "transition") {
            const template =
                transitionStyles.find(
                    (style) => style.id === selectedStyleId,
                ) || EPUB_TRANSITION_STYLES[0];
            transitionDraftMode = template?.markup?.includes("te-divider-img")
                ? "image"
                : template?.markup?.includes("te-transition-text") ||
                    template?.id === "transition-fg1-stars"
                  ? "text"
                  : "css";
            applyContentTemplate(template);
        }
    }

    function loadSavedStyles() {
        if (typeof localStorage === "undefined") return [];
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed?.styles)
                ? parsed.styles
                      .filter(
                          (style: Partial<EpubStyleModule>) =>
                              style &&
                              style.id &&
                              style.kind &&
                              style.name &&
                              style.css,
                      )
                      .map(normalizeSavedStyle)
                : [];
        } catch (error) {
            console.warn("读取 EPUB 样式库失败:", error);
            return [];
        }
    }

    function normalizeSavedStyle(style: EpubStyleModule) {
        if (style.kind !== "title") {
            return { ...style } satisfies EpubStyleModule;
        }
        const legacyNumberCss = style.titleCssA || "";
        const legacyNameCss = style.titleCssB || style.titleCssA || "";
        return {
            ...style,
            titleLayout:
                style.titleLayout ||
                (style.titleNameCss || style.titleCssB ? "split" : "single"),
            titleNumberCss: style.titleNumberCss || legacyNumberCss,
            titleNameCss: style.titleNameCss || legacyNameCss,
        } satisfies EpubStyleModule;
    }

    function persistSavedStyles(nextStyles = savedStyles) {
        if (typeof localStorage === "undefined") return;
        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({ version: 1, styles: nextStyles }),
        );
    }

    function makeStyleId(prefix: string) {
        return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    }

    function applyContentTemplate(style: EpubStyleModule | undefined) {
        if (!style) return;
        contentName = t("{name}（自定义）", {
            name: t(style.name),
        });
        contentCss = style.css;
        contentMarkup = style.markup || "";
        contentPreviewDataUrl =
            style.sampleDataUrl ||
            style.previewHtml.match(/<img\b[^>]*\bsrc="([^"]+)"/i)?.[1] ||
            "";
        contentPreviewFileName = "";
        contentMessage = "";
    }

    function applyTransitionDraftMode(mode: TransitionDraftMode) {
        transitionDraftMode = mode;
        const styleId =
            mode === "text"
                ? "transition-text-label"
                : mode === "image"
                  ? "transition-image-divider"
                  : "transition-css-diamond";
        applyContentTemplate(
            EPUB_TRANSITION_STYLES.find((style) => style.id === styleId),
        );
    }

    function contentSelectors(css: string, markup: string) {
        const names = Array.from(
            `${css}\n${markup}`.matchAll(
                /class\s*=\s*["'][^"']*["']|\.([A-Za-z_][\w-]*)/g,
            ),
        ).flatMap((match) => {
            if (match[1]) return [match[1]];
            return Array.from(match[0].matchAll(/\b([A-Za-z_][\w-]*)\b/g))
                .map((part) => part[1])
                .filter((name) => name.startsWith("te-") || name === "fg1");
        });
        return Array.from(new Set(names))
            .map((name) => `.${name}`)
            .slice(0, 12);
    }

    function previewContentMarkup(markup: string, dataUrl: string) {
        const previewUrl = dataUrl || DEFAULT_CONTENT_PREVIEW_URL;
        if (!previewUrl) return markup;
        return markup.replace(
            /(<img\b[^>]*\bsrc\s*=\s*)(["']).*?\2/i,
            `$1$2${previewUrl}$2`,
        );
    }

    function contentPreviewHtml(
        kind: "illustration" | "transition",
        markup: string,
        dataUrl: string,
    ) {
        const hydratedMarkup = previewContentMarkup(markup, dataUrl);
        return `<main class="te-preview-page">
      <p class="te-paragraph">夜色沉入城市边缘，风从旧站台吹过。</p>
      ${hydratedMarkup}
      <p class="te-paragraph">片刻之后，她重新踏上了通往远方的路。</p>
    </main>`;
    }

    function resolveTitleStyle(id: string | undefined) {
        return (
            titleStyles.find((style) => style.id === id) ||
            titleStyles.find(
                (style) => style.id === DEFAULT_HEADER_TITLE_STYLE_ID,
            ) ||
            titleStyles[0] ||
            EPUB_TITLE_STYLES[0]
        );
    }

    function resolveHeaderTitleStyle(style: EpubStyleModule) {
        return resolveTitleStyle(style.boundTitleStyleId);
    }

    function buildPreviewDoc(style: EpubStyleModule) {
        const dark = isDarkTheme;
        // 深色直接写进 srcdoc，避免 iframe 首帧闪白；浅色保持原样
        const shellBackground = dark ? PAPER_DARK_BG : "#eef2f7";
        const paperBackgroundColor = dark ? PAPER_DARK_BG : "#fffdf8";
        const defaultTextColor = dark ? PAPER_DARK_TEXT : "#172033";
        const paragraphTextColor = dark ? PAPER_DARK_TEXT : "#263244";
        const boundTitleStyle =
            style.kind === "header" ? resolveHeaderTitleStyle(style) : null;
        const hasHeaderPreview = style.kind === "header";
        const previewHtml =
            style.kind === "header"
                ? headerPreviewHtml(
                      style.sampleDataUrl || "",
                      resolveTitleLayout(boundTitleStyle),
                  )
                : style.previewHtml || fallbackPreviewHtml(style);
        const previewCss =
            style.kind === "header"
                ? `${boundTitleStyle?.css || EPUB_HEADER_PREVIEW_TITLE_CSS}\n\n${style.css}`
                : style.css;
        const spacingCss = hasHeaderPreview
            ? `.te-header-figure {
        margin-bottom: 1.15em;
      }

      .te-header-figure + .te-chapter-title {
        margin-top: 0.85em;
      }

      .te-chapter-title {
        margin-bottom: 2.15em;
      }`
            : style.kind === "title"
              ? `.te-chapter-title {
        margin-top: 2.65em;
        margin-bottom: 2.45em;
      }

      p.te-paragraph:first-of-type {
        margin-top: 0;
      }`
              : "";
        const baseCss = `
      html, body {
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0;
        overflow: hidden;
        background: ${shellBackground};
        color: ${defaultTextColor};
        font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
      }

      body {
        box-sizing: border-box;
      }

      .te-preview-page {
        width: 100%;
        height: 100%;
        box-sizing: border-box;
        padding: ${hasHeaderPreview ? "0 24px 42px" : "46px 24px 42px"};
        overflow: ${style.kind === "illustration" ? "auto" : "hidden"};
        background: ${paperBackgroundColor};
      }

      .te-preview-header-page {
        padding-top: 0;
      }

      p.te-paragraph {
        margin: 0 0 0.85em;
        color: ${paragraphTextColor};
        font-family: "DK-SONGTI", "SimSun", serif;
        font-size: 16px;
        line-height: 1.75;
        text-align: justify;
        text-indent: 2em;
      }

      .te-header-placeholder {
        min-height: 190px;
        background:
          linear-gradient(135deg, rgba(14, 116, 144, 0.7), rgba(15, 23, 42, 0.85)),
          radial-gradient(circle at 22% 28%, rgba(255, 251, 235, 0.85), transparent 24%),
          linear-gradient(150deg, #93c5fd, #fda4af);
      }

    `;
        return `<!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <style>${baseCss}</style>
          <style>${previewCss}</style>
          <style>${spacingCss}</style>
        </head>
        <body>${previewHtml}</body>
      </html>`;
    }

    function resolveTitleLayout(
        style: EpubStyleModule | null | undefined,
    ): EpubTitleLayout {
        if (style?.titleLayout) return style.titleLayout;
        return style?.titleNameCss || style?.titleCssB ? "split" : "single";
    }

    function fallbackPreviewHtml(style: EpubStyleModule) {
        if (style.kind === "header") {
            return headerPreviewHtml(style.sampleDataUrl || "");
        }
        return titlePreviewHtml(resolveTitleLayout(style));
    }

    function sampleParagraphs() {
        return `
      <p class="te-paragraph">夜色沉入城市边缘，风从旧站台吹过，带着潮湿的铁锈味。</p>
      <p class="te-paragraph">她合上手中的书，抬头看见远处灯塔亮起，像一枚缓慢落下的星。</p>
    `;
    }

    function titleMarkup(mode: EpubTitleLayout) {
        return mode === "split"
            ? `<h3 class="te-chapter-title"><span class="te-chapter-number">第十二章</span><span class="te-chapter-name">灯塔来信</span></h3>`
            : `<h3 class="te-chapter-title">第十二章 灯塔来信</h3>`;
    }

    function headerPreviewHtml(
        dataUrl: string,
        titleMode: EpubTitleLayout = "split",
    ) {
        const image = dataUrl
            ? `<img class="te-header-image" src="${dataUrl}" alt="" />`
            : `<div class="te-header-image te-header-placeholder"></div>`;
        return `
      <main class="te-preview-page te-preview-header-page">
        <figure class="te-header-figure" aria-label="头图预览">
          ${image}
        </figure>
        ${titleMarkup(titleMode)}
        ${sampleParagraphs()}
      </main>
    `;
    }

    function titlePreviewHtml(mode: EpubTitleLayout) {
        return `<main class="te-preview-page">${titleMarkup(mode)}${sampleParagraphs()}</main>`;
    }

    function headerBaseCss() {
        return `.te-header-figure {
  margin: 0 -1.5em 1.6em;
  padding: 0;
  position: relative;
  overflow: hidden;
  line-height: 0;
  text-align: center;
  text-indent: 0;
  duokan-text-indent: 0;
  duokan-bleed: lefttopright;
}

.te-header-image {
  display: block;
  width: 100%;
  max-width: none;
  height: auto;
  object-fit: cover;
}

.te-header-caption {
  display: none;
}`;
    }

    function normalizeDeclarations(css: string) {
        const trimmed = css.trim();
        if (!trimmed) return "";
        return /;\s*$/.test(trimmed) ? trimmed : `${trimmed};`;
    }

    function buildTitlePartsCss() {
        const numberCss = normalizeDeclarations(titleNumberCss);
        const nameCss = normalizeDeclarations(titleNameCss);
        if (titleLayout === "split") {
            return `.te-chapter-title {
  margin: 2em 0 3em;
  text-align: center;
  text-indent: 0;
}

.te-chapter-number {
  display: block;
  ${numberCss}
}

.te-chapter-name {
  display: block;
  ${nameCss}
}`;
        }
        return `.te-chapter-title {
  margin: 2em 0 3em;
  text-align: center;
  text-indent: 0;
  ${nameCss}
}`;
    }

    function buildDraftStyle(): EpubStyleModule | null {
        if (viewMode === "header") {
            if (!headerDraft) return null;
            return {
                id: "header-draft",
                kind: "header",
                target: "header-image",
                sourceKind: "saved",
                name: headerName.trim() || t("未命名头图样式"),
                description: t(
                    "样板长边已规范为 {edge}px，保存生成后的透明样板图，尺寸 {width}x{height}。",
                    {
                        edge: HEADER_TEMPLATE_LONG_EDGE,
                        width: headerDraft.width,
                        height: headerDraft.height,
                    },
                ),
                selectors: [
                    "body.te-chapter-page",
                    EPUB_STYLE_INTERFACE.headerFigure,
                    EPUB_STYLE_INTERFACE.headerImage,
                    EPUB_STYLE_INTERFACE.headerCaption,
                ],
                usage: t(
                    "保存后制作 EPUB 可用该透明样板生成贴边章节头图。",
                ),
                css: headerBaseCss(),
                previewHtml: headerPreviewHtml(
                    headerDraft.sampleDataUrl,
                    resolveTitleLayout(resolveTitleStyle(headerTitleStyleId)),
                ),
                sampleDataUrl: headerDraft.sampleDataUrl,
                sampleWidth: headerDraft.width,
                sampleHeight: headerDraft.height,
                originalSampleWidth: headerDraft.originalWidth,
                originalSampleHeight: headerDraft.originalHeight,
                boundTitleStyleId: headerTitleStyleId || undefined,
            };
        }
        if (viewMode === "title") {
            if (titleCssError) return null;
            const css =
                titleInputMode === "full"
                    ? titleFullCss.trim()
                    : buildTitlePartsCss();
            const split =
                titleLayout === "split" ||
                /\.te-chapter-(?:number|name)\b/.test(css);
            return {
                id: "title-draft",
                kind: "title",
                target: "chapter-title",
                sourceKind: "saved",
                name: titleName.trim() || t("未命名标题样式"),
                description:
                    titleInputMode === "full"
                        ? t("自定义完整 CSS 定义。")
                        : split
                          ? t("number/name 双行标题样式。")
                          : t("name 单行标题样式。"),
                selectors: split
                    ? [
                          EPUB_STYLE_INTERFACE.chapterTitle,
                          EPUB_STYLE_INTERFACE.chapterNumber,
                          EPUB_STYLE_INTERFACE.chapterName,
                      ]
                    : [EPUB_STYLE_INTERFACE.chapterTitle],
                usage:
                    titleInputMode === "full"
                        ? t("保存完整 CSS，制作时按命名接口自动应用。")
                        : t(
                              "保存 number/name 样式内容，制作时自动套到标题结构。",
                          ),
                css,
                previewHtml: titlePreviewHtml(split ? "split" : "single"),
                titleLayout: split ? "split" : "single",
                titleNumberCss:
                    titleInputMode === "parts" && split
                        ? titleNumberCss.trim()
                        : "",
                titleNameCss:
                    titleInputMode === "parts" ? titleNameCss.trim() : "",
            };
        }
        if (viewMode === "illustration" || viewMode === "transition") {
            if (validateContentStyle(false)) return null;
            const kind = viewMode;
            const markup = contentMarkup.trim();
            const annotation =
                kind === "illustration" &&
                /te-annotation-(?:toggle|popup|trigger)/.test(
                    `${contentCss}\n${markup}`,
                );
            return {
                id: `${kind}-draft`,
                kind,
                target:
                    kind === "transition"
                        ? "transition"
                        : annotation
                          ? "annotation-illustration"
                          : "illustration",
                sourceKind: "saved",
                name:
                    contentName.trim() ||
                    (kind === "transition"
                        ? t("未命名转场样式")
                        : t("未命名插图样式")),
                description:
                    kind === "transition"
                        ? t("自定义转场 CSS 与 XHTML。")
                        : t("自定义插图 CSS 与 XHTML。"),
                selectors: contentSelectors(contentCss, markup),
                usage:
                    kind === "transition"
                        ? t("默认用于替换前后都有正文的单段孤立省略号。")
                        : t(
                              "将图片路径、替代文字和图注替换为实际内容后插入正文。",
                          ),
                css: contentCss.trim(),
                markup,
                previewHtml: contentPreviewHtml(
                    kind,
                    markup,
                    contentPreviewDataUrl,
                ),
                sampleDataUrl: contentPreviewDataUrl || undefined,
                replacementMode:
                    kind === "transition" ? "isolated-ellipsis" : undefined,
            };
        }
        return null;
    }

    function validateUnsafeCss(css: string) {
        if (/<\/?\s*script/i.test(css))
            return t("CSS 中不能包含 script。");
        if (/@import/i.test(css)) return t("CSS 中暂不允许 @import。");
        if (/javascript\s*:/i.test(css))
            return t("CSS 中不能包含 javascript: URL。");
        return "";
    }

    function validateContentStyle(requireName: boolean) {
        if (viewMode !== "illustration" && viewMode !== "transition") return "";
        if (requireName && !contentName.trim())
            return t("请填写样式名称。");
        if (!contentCss.trim()) return t("CSS 不能为空。");
        const cssError = validateUnsafeCss(contentCss);
        if (cssError) return cssError;
        if (!contentMarkup.trim()) return t("XHTML 结构不能为空。");
        if (
            /<\/?\s*script/i.test(contentMarkup) ||
            /\bon\w+\s*=/i.test(contentMarkup) ||
            /javascript\s*:/i.test(contentMarkup)
        ) {
            return t("XHTML 中不能包含脚本、事件属性或 javascript: URL。");
        }
        return "";
    }

    function validateDeclarationBlock(
        label: string,
        css: string,
        required: boolean,
    ) {
        const trimmed = css.trim();
        if (!trimmed)
            return required ? t("{label} 不能为空。", { label }) : "";
        const unsafe = validateUnsafeCss(trimmed);
        if (unsafe) return unsafe;
        if (/[{}]/.test(trimmed))
            return t("{label} 只填写样式内容，不要写选择器或大括号。", {
                label,
            });
        return "";
    }

    function validateFullCss(css: string) {
        const trimmed = css.trim();
        if (!trimmed) return t("完整 CSS 不能为空。");
        const unsafe = validateUnsafeCss(trimmed);
        if (unsafe) return unsafe;
        if (!/\.[A-Za-z_][\w-]*/.test(trimmed))
            return t("完整 CSS 至少要包含一个标准 class 选择器。");
        const classNames = Array.from(
            trimmed.matchAll(/\.([A-Za-z_][\w-]*)/g),
        ).map((match) => match[1]);
        const invalid = classNames.filter(
            (className) => !SAFE_CLASS_NAMES.has(className),
        );
        if (invalid.length)
            return t("存在不符合命名规范的 class：{classes}", {
                classes: Array.from(new Set(invalid)).join(", "),
            });
        const offTarget = classNames.filter(
            (className) => !TITLE_STYLE_CLASS_NAMES.has(className),
        );
        if (offTarget.length)
            return t(
                "标题样式暂只允许章节标题接口：{classes} 将放到单独样式列表处理。",
                {
                    classes: Array.from(new Set(offTarget)).join(", "),
                },
            );
        return "";
    }

    function validateTitleCssOnly() {
        if (viewMode !== "title") return "";
        if (titleInputMode === "full") return validateFullCss(titleFullCss);
        if (titleLayout === "split") {
            return (
                validateDeclarationBlock(
                    t("number 样式"),
                    titleNumberCss,
                    true,
                ) ||
                validateDeclarationBlock(
                    t("name 样式"),
                    titleNameCss,
                    true,
                )
            );
        }
        return validateDeclarationBlock(
            t("name 样式"),
            titleNameCss,
            true,
        );
    }

    function validateTitleForSave() {
        if (!titleName.trim()) return t("请填写样式名称。");
        return validateTitleCssOnly();
    }

    function readFileAsDataUrl(file: File) {
        return new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () =>
                reject(reader.error || new Error(t("读取图片失败")));
            reader.readAsDataURL(file);
        });
    }

    function imageFromDataUrl(dataUrl: string) {
        return new Promise<HTMLImageElement>((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () =>
                reject(new Error(t("图片加载失败")));
            image.src = dataUrl;
        });
    }

    function drawImageCover(
        ctx: CanvasRenderingContext2D,
        image: HTMLImageElement,
        width: number,
        height: number,
    ) {
        const imageWidth = image.naturalWidth || image.width || 1;
        const imageHeight = image.naturalHeight || image.height || 1;
        const scale = Math.max(width / imageWidth, height / imageHeight);
        const drawWidth = imageWidth * scale;
        const drawHeight = imageHeight * scale;
        const drawX = (width - drawWidth) / 2;
        const drawY = (height - drawHeight) / 2;
        ctx.drawImage(image, drawX, drawY, drawWidth, drawHeight);
    }

    async function importContentPreviewImage(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        if (!file.type.startsWith("image/")) {
            contentMessage = t("请选择图片文件。");
            input.value = "";
            return;
        }
        try {
            contentPreviewDataUrl = await readFileAsDataUrl(file);
            contentPreviewFileName = file.name;
            contentMessage = t(
                "预览图片已更新；XHTML 中仍保留 EPUB 内部相对路径。",
            );
        } catch (error) {
            contentMessage = t("读取图片失败：{error}", {
                error: String(error),
            });
        } finally {
            input.value = "";
        }
    }

    async function importHeaderSample(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        if (!file.type.startsWith("image/")) {
            headerMessage = t("请选择图片样板。");
            input.value = "";
            return;
        }
        try {
            const dataUrl = await readFileAsDataUrl(file);
            const image = await imageFromDataUrl(dataUrl);
            const originalWidth = image.naturalWidth || image.width;
            const originalHeight = image.naturalHeight || image.height;
            const longEdge = Math.max(originalWidth, originalHeight, 1);
            const scale = HEADER_TEMPLATE_LONG_EDGE / longEdge;
            const width = Math.max(1, Math.round(originalWidth * scale));
            const height = Math.max(1, Math.round(originalHeight * scale));

            const templateCanvas = document.createElement("canvas");
            templateCanvas.width = width;
            templateCanvas.height = height;
            const templateCtx = templateCanvas.getContext("2d");
            if (!templateCtx) throw new Error(t("无法创建画布。"));
            templateCtx.imageSmoothingEnabled = true;
            templateCtx.imageSmoothingQuality = "high";
            templateCtx.drawImage(image, 0, 0, width, height);

            const defaultCanvas = document.createElement("canvas");
            defaultCanvas.width = width;
            defaultCanvas.height = height;
            const defaultCtx = defaultCanvas.getContext("2d");
            if (!defaultCtx)
                throw new Error(t("无法创建默认头图画布。"));
            const fixedHeaderImage = await imageFromDataUrl(
                FIXED_HEADER_PREVIEW_URL,
            );
            defaultCtx.imageSmoothingEnabled = true;
            defaultCtx.imageSmoothingQuality = "high";
            drawImageCover(defaultCtx, fixedHeaderImage, width, height);
            defaultCtx.save();
            defaultCtx.globalCompositeOperation = "destination-in";
            defaultCtx.drawImage(templateCanvas, 0, 0);
            defaultCtx.restore();

            headerDraft = {
                fileName: file.name,
                sampleDataUrl: defaultCanvas.toDataURL("image/png"),
                width,
                height,
                originalWidth,
                originalHeight,
            };
            if (!headerName.trim())
                headerName = file.name.replace(/\.[^.]+$/, "");
            headerMessage = t(
                "已按长边 {edge}px 生成遮罩预览：{width}x{height}（原图 {originalWidth}x{originalHeight}）。",
                {
                    edge: HEADER_TEMPLATE_LONG_EDGE,
                    width,
                    height,
                    originalWidth,
                    originalHeight,
                },
            );
        } catch (error) {
            headerDraft = null;
            headerMessage = t("导入失败：{error}", {
                error: String(error),
            });
        } finally {
            input.value = "";
        }
    }

    function saveHeaderStyle() {
        if (!headerName.trim()) {
            headerMessage = t("请填写样式名称。");
            return;
        }
        if (!headerDraft) {
            headerMessage = t("请先导入样板图片。");
            return;
        }
        const style: EpubStyleModule = {
            ...buildDraftStyle()!,
            id: makeStyleId("header"),
            name: headerName.trim(),
            sourceKind: "saved",
        };
        const nextStyles = [style, ...savedStyles];
        savedStyles = nextStyles;
        persistSavedStyles(nextStyles);
        selectedStyleId = style.id;
        panelMode = "browse";
        // 样板已经进样式库了，内存里这份 dataURL 没有用了 —— 但只在真机上释放。
        // 桌面以前保存后再点「新增」还能看到刚导入的样板与尺寸，是既有行为；
        // 无条件清空会让桌面看到「未导入」+「已保存到样式库。」的矛盾组合。
        if (dropsDraftOnPhone()) headerDraft = null;
        headerMessage = t("已保存到样式库。");
    }

    function updateSelectedHeaderTitleBinding(titleStyleId: string) {
        if (
            !selectedStyle ||
            selectedStyle.kind !== "header" ||
            selectedStyle.sourceKind !== "saved"
        )
            return;
        const titleStyle = resolveTitleStyle(titleStyleId);
        const nextStyles = savedStyles.map((style) => {
            if (style.id !== selectedStyle.id) return style;
            return {
                ...style,
                boundTitleStyleId: titleStyle?.id,
                previewHtml: headerPreviewHtml(
                    style.sampleDataUrl || "",
                    resolveTitleLayout(titleStyle),
                ),
            };
        });
        savedStyles = nextStyles;
        persistSavedStyles(nextStyles);
    }

    function saveTitleStyle() {
        const error = validateTitleForSave();
        if (error) {
            titleMessage = error;
            return;
        }
        const draft = buildDraftStyle();
        if (!draft) {
            titleMessage = t("请先确认样式预览无误。");
            return;
        }
        const style: EpubStyleModule = {
            ...draft,
            id: makeStyleId("title"),
            name: titleName.trim(),
            sourceKind: "saved",
        };
        const nextStyles = [style, ...savedStyles];
        savedStyles = nextStyles;
        persistSavedStyles(nextStyles);
        selectedStyleId = style.id;
        panelMode = "browse";
        titleMessage = t("已保存到样式库。");
    }

    function saveContentStyle() {
        const error = validateContentStyle(true);
        if (error) {
            contentMessage = error;
            return;
        }
        const draft = buildDraftStyle();
        if (
            !draft ||
            (draft.kind !== "illustration" && draft.kind !== "transition")
        ) {
            contentMessage = t("请先确认样式预览无误。");
            return;
        }
        const style: EpubStyleModule = {
            ...draft,
            id: makeStyleId(draft.kind),
            name: contentName.trim(),
            sourceKind: "saved",
        };
        const nextStyles = [style, ...savedStyles];
        savedStyles = nextStyles;
        persistSavedStyles(nextStyles);
        selectedStyleId = style.id;
        panelMode = "browse";
        contentMessage = t("已保存到样式库。");
    }

    function deleteSelectedStyle() {
        if (!selectedStyle || selectedStyle.sourceKind !== "saved") return;
        const nextStyles = savedStyles.filter(
            (style) => style.id !== selectedStyle.id,
        );
        savedStyles = nextStyles;
        persistSavedStyles(nextStyles);
        selectedStyleId =
            currentStyles.find((style) => style.sourceKind !== "saved")?.id ||
            currentStyles[0]?.id ||
            "";
    }

    async function copyStyleText(value: string, successMessage: string) {
        try {
            await navigator.clipboard.writeText(value);
            copyMessage = successMessage;
        } catch (error) {
            copyMessage = t("复制失败：{error}", {
                error: String(error),
            });
        }
        window.setTimeout(() => {
            copyMessage = "";
        }, 1800);
    }

    async function copyCss() {
        if (!selectedStyle) return;
        await copyStyleText(selectedStyle.css, t("已复制 CSS"));
    }

    async function copyMarkup() {
        if (!selectedStyle?.markup) return;
        await copyStyleText(selectedStyle.markup, t("已复制 XHTML"));
    }
</script>

<svelte:head>
    <title>EPUB 样式库 - TEpub Editor</title>
</svelte:head>

<div class="style-library-page" class:is-creating={panelMode === "create"}>
    <main class="library-workspace">
        <aside class="style-sidebar">
            <div class="mode-tabs" aria-label="样式分类">
                <button
                    type="button"
                    class:active={viewMode === "header"}
                    on:click={() => setMode("header")}>头图样式</button
                >
                <button
                    type="button"
                    class:active={viewMode === "title"}
                    on:click={() => setMode("title")}>标题样式</button
                >
                <button
                    type="button"
                    class:active={viewMode === "illustration"}
                    on:click={() => setMode("illustration")}>插图样式</button
                >
                <button
                    type="button"
                    class:active={viewMode === "transition"}
                    on:click={() => setMode("transition")}>转场样式</button
                >
                <button
                    type="button"
                    class:active={viewMode === "interface"}
                    on:click={() => setMode("interface")}>接口</button
                >
            </div>

            {#if viewMode === "interface"}
                <div class="interface-panel">
                    <h2>标准命名接口</h2>
                    <p>
                        完整 CSS 只能使用这些 `te-*`
                        命名，制作逻辑后续按接口自动套用。
                    </p>
                    <div class="interface-list">
                        {#each interfaceRows as row}
                            <div>
                                <strong>{row.slot}</strong>
                                <code>{row.selector}</code>
                                <small>{t(row.note)}</small>
                            </div>
                        {/each}
                    </div>
                </div>
            {:else}
                <div class="sidebar-actions">
                    <button
                        type="button"
                        class:active={panelMode === "browse"}
                        on:click={() => {
                            // 放弃新建 = 头图样板也不再需要，一并清掉：
                            // 它是整张 dataURL，留着纯占内存，而且会让
                            // 「保存」在下次进入时空有一个旧样板可存。
                            // 只在真机做 —— 桌面（含被拖窄的窗口）上
                            // 「浏览一下列表再回来」不该把已经导入的样板弄丢。
                            if (dropsDraftOnPhone()) {
                                headerDraft = null;
                                headerMessage = "";
                            }
                            panelMode = "browse";
                        }}>浏览</button
                    >
                    <button
                        type="button"
                        class:active={panelMode === "create"}
                        on:click={() => startCreate(viewMode as EpubStyleKind)}
                        >新增</button
                    >
                </div>
                <div class="style-list">
                    {#each currentStyles as style}
                        <button
                            type="button"
                            class="style-row"
                            class:active={panelMode === "browse" &&
                                selectedStyleId === style.id}
                            on:click={() => {
                                panelMode = "browse";
                                selectedStyleId = style.id;
                            }}
                        >
                            <span>{t(style.name)}</span>
                            <small
                                >{style.sourceKind === "saved"
                                    ? t("自定义")
                                    : t("内置")} · {t(style.description)}</small
                            >
                        </button>
                    {/each}
                </div>
            {/if}
        </aside>

        <section class="preview-pane">
            {#if viewMode === "interface"}
                <div class="interface-preview">
                    <h2>后续接入方式</h2>
                    <p>
                        头图与标题样式用于制作模板；插图和转场样式同时提供标准
                        CSS 与 XHTML 结构。制作 EPUB 时按标准 class 输出即可。
                    </p>
                    <pre>{JSON.stringify(EPUB_STYLE_INTERFACE, null, 2)}</pre>
                </div>
            {:else if panelMode === "create" && viewMode === "header"}
                <div class="preview-head">
                    <div>
                        <h2>新增头图样式</h2>
                        <p>
                            样板图片导入后长边统一调整为
                            1080，并生成贴边默认头图预览。
                        </p>
                    </div>
                    <button type="button" on:click={saveHeaderStyle}
                        >确认保存</button
                    >
                </div>
                <div class="create-grid">
                    <form
                        class="create-form"
                        on:submit|preventDefault={saveHeaderStyle}
                    >
                        <label>
                            <span>样式名称</span>
                            <input
                                type="text"
                                bind:value={headerName}
                                placeholder="例如：卷首横幅模板"
                            />
                        </label>
                        <label>
                            <span>绑定标题样式</span>
                            <CustomSelect
                                className="style-binding-select"
                                value={headerTitleStyleId}
                                options={titleStyleOptions}
                                on:change={(event) =>
                                    (headerTitleStyleId = event.detail)}
                            />
                        </label>
                        <div class="file-row">
                            <input
                                bind:this={headerInput}
                                class="file-input"
                                type="file"
                                accept="image/*"
                                on:change={importHeaderSample}
                            />
                            <button
                                type="button"
                                on:click={() => headerInput?.click()}
                                >导入样板图片</button
                            >
                            <span>{headerDraft?.fileName || "未导入"}</span>
                        </div>
                        {#if headerDraft}
                            <div class="meta-grid">
                                <span>原始尺寸</span><strong
                                    >{headerDraft.originalWidth}x{headerDraft.originalHeight}</strong
                                >
                                <span>保存尺寸</span><strong
                                    >{headerDraft.width}x{headerDraft.height}</strong
                                >
                            </div>
                        {/if}
                        {#if headerMessage}
                            <p class="form-message">{headerMessage}</p>
                        {/if}
                    </form>
                    <div class="live-preview">
                        {#if draftPreviewDoc}
                            <iframe
                                title="头图样式预览"
                                srcdoc={draftPreviewDoc}
                            ></iframe>
                        {:else}
                            <div class="preview-empty">
                                导入样板后在这里预览贴边显示的默认头图。
                            </div>
                        {/if}
                    </div>
                </div>
            {:else if panelMode === "create" && viewMode === "title"}
                <div class="preview-head">
                    <div>
                        <h2>新增标题样式</h2>
                        <p>
                            分段模式只填 number/name
                            样式内容；全部定义模式必须使用标准 `te-*` 命名。
                        </p>
                    </div>
                    <button
                        type="button"
                        on:click={saveTitleStyle}
                        disabled={!!titleCssError}>确认保存</button
                    >
                </div>
                <div class="create-grid">
                    <form
                        class="create-form title-form"
                        on:submit|preventDefault={saveTitleStyle}
                    >
                        <label>
                            <span>样式名称</span>
                            <input
                                type="text"
                                bind:value={titleName}
                                placeholder="例如：红色双行章题"
                            />
                        </label>
                        <div class="segmented">
                            <button
                                type="button"
                                class:active={titleInputMode === "parts"}
                                on:click={() => (titleInputMode = "parts")}
                                >分段样式</button
                            >
                            <button
                                type="button"
                                class:active={titleInputMode === "full"}
                                on:click={() => (titleInputMode = "full")}
                                >全部定义</button
                            >
                        </div>
                        <div class="segmented">
                            <button
                                type="button"
                                class:active={titleLayout === "split"}
                                on:click={() => (titleLayout = "split")}
                                >双行</button
                            >
                            <button
                                type="button"
                                class:active={titleLayout === "single"}
                                on:click={() => (titleLayout = "single")}
                                >单行</button
                            >
                        </div>
                        {#if titleInputMode === "parts"}
                            {#if titleLayout === "split"}
                                <label>
                                    <span>number 样式</span>
                                    <textarea
                                        rows="6"
                                        bind:value={titleNumberCss}
                                        placeholder="章节序号样式，只写 CSS 声明"
                                    ></textarea>
                                </label>
                            {/if}
                            <label>
                                <span>name 样式</span>
                                <textarea
                                    rows="6"
                                    bind:value={titleNameCss}
                                    placeholder="章节名样式，只写 CSS 声明"
                                ></textarea>
                            </label>
                        {:else}
                            <label>
                                <span>完整 CSS</span>
                                <textarea
                                    rows="15"
                                    bind:value={titleFullCss}
                                    placeholder=".te-chapter-title &#123; ... &#125;"
                                ></textarea>
                            </label>
                        {/if}
                        {#if titleCssError || titleMessage}
                            <p
                                class:error={!!titleCssError}
                                class="form-message"
                            >
                                {titleCssError || titleMessage}
                            </p>
                        {/if}
                    </form>
                    <div class="live-preview">
                        {#if draftPreviewDoc}
                            <iframe
                                title="标题样式预览"
                                srcdoc={draftPreviewDoc}
                            ></iframe>
                        {:else}
                            <div class="preview-empty">
                                修正 CSS 后在这里预览标题样式。
                            </div>
                        {/if}
                    </div>
                </div>
            {:else if panelMode === "create" && (viewMode === "illustration" || viewMode === "transition")}
                <div class="preview-head">
                    <div>
                        <h2>
                            {t("新增{kind}样式", {
                                kind:
                                    viewMode === "illustration"
                                        ? t("插图")
                                        : t("转场"),
                            })}
                        </h2>
                        <p>
                            编辑可复用的 CSS 与
                            XHTML；导入图片只用于样式库预览，不会改写 XHTML 中的
                            EPUB 相对路径。
                        </p>
                    </div>
                    <button
                        type="button"
                        on:click={saveContentStyle}
                        disabled={!!contentStyleError}>确认保存</button
                    >
                </div>
                <div class="create-grid">
                    <form
                        class="create-form content-form"
                        on:submit|preventDefault={saveContentStyle}
                    >
                        {#if viewMode === "transition"}
                            <div
                                class="segmented three-way"
                                aria-label="转场类型"
                            >
                                <button
                                    type="button"
                                    class:active={transitionDraftMode ===
                                        "text"}
                                    on:click={() =>
                                        applyTransitionDraftMode("text")}
                                    >文本</button
                                >
                                <button
                                    type="button"
                                    class:active={transitionDraftMode === "css"}
                                    on:click={() =>
                                        applyTransitionDraftMode("css")}
                                    >纯 CSS</button
                                >
                                <button
                                    type="button"
                                    class:active={transitionDraftMode ===
                                        "image"}
                                    on:click={() =>
                                        applyTransitionDraftMode("image")}
                                    >图片</button
                                >
                            </div>
                        {/if}
                        <label>
                            <span>样式名称</span>
                            <input
                                type="text"
                                bind:value={contentName}
                                placeholder={viewMode === "illustration"
                                    ? t("例如：档案卡片插图")
                                    : t("例如：章节菱形转场")}
                            />
                        </label>
                        <label>
                            <span>完整 CSS</span>
                            <textarea
                                rows="12"
                                bind:value={contentCss}
                                placeholder=".te-illustration &#123; ... &#125;"
                            ></textarea>
                        </label>
                        <label>
                            <span>XHTML 结构</span>
                            <textarea
                                rows="8"
                                bind:value={contentMarkup}
                                placeholder="&lt;figure class=&quot;te-illustration&quot;&gt;...&lt;/figure&gt;"
                            ></textarea>
                        </label>
                        <div class="file-row">
                            <input
                                bind:this={contentInput}
                                class="file-input"
                                type="file"
                                accept="image/*"
                                on:change={importContentPreviewImage}
                            />
                            <button
                                type="button"
                                on:click={() => contentInput?.click()}
                                >导入预览图片</button
                            >
                            <span
                                >{contentPreviewFileName ||
                                    "使用内置普通插图预览"}</span
                            >
                        </div>
                        {#if contentStyleError || contentMessage}
                            <p
                                class:error={!!contentStyleError}
                                class="form-message"
                            >
                                {contentStyleError || contentMessage}
                            </p>
                        {/if}
                    </form>
                    <div class="live-preview">
                        {#if draftPreviewDoc}
                            <iframe
                                title={t("新增{kind}样式预览", {
                                    kind:
                                        viewMode === "illustration"
                                            ? t("插图")
                                            : t("转场"),
                                })}
                                srcdoc={draftPreviewDoc}
                            ></iframe>
                        {:else}
                            <div class="preview-empty">
                                填写有效的 CSS 与 XHTML 后在这里实时预览。
                            </div>
                        {/if}
                    </div>
                </div>
            {:else if selectedStyle}
                <div class="preview-head">
                    <div>
                        <h2>{t(selectedStyle.name)}</h2>
                        <p>{t(selectedStyle.usage)}</p>
                    </div>
                    <div class="preview-actions">
                        {#if selectedStyle.sourceKind === "saved"}
                            <button
                                type="button"
                                class="danger"
                                on:click={deleteSelectedStyle}>删除</button
                            >
                        {/if}
                        {#if selectedStyle.markup}
                            <button type="button" on:click={copyMarkup}
                                >复制 XHTML</button
                            >
                        {/if}
                        <button type="button" on:click={copyCss}
                            >复制 CSS</button
                        >
                    </div>
                </div>

                <div class="preview-grid">
                    <div class="live-preview">
                        <iframe
                            title={t("{name} 预览", {
                                name: t(selectedStyle.name),
                            })}
                            srcdoc={selectedPreviewDoc}
                        ></iframe>
                    </div>
                    <div class="style-detail">
                        <section>
                            <h3>接口选择器</h3>
                            <div class="selector-list">
                                {#each selectedStyle.selectors as selector}
                                    <code>{selector}</code>
                                {/each}
                            </div>
                        </section>
                        {#if selectedStyle.kind === "header" && selectedStyle.sampleWidth && selectedStyle.sampleHeight}
                            <section>
                                <h3>头图样板</h3>
                                <div class="meta-grid compact">
                                    <span>保存尺寸</span><strong
                                        >{selectedStyle.sampleWidth}x{selectedStyle.sampleHeight}</strong
                                    >
                                    <span>原始尺寸</span><strong
                                        >{selectedStyle.originalSampleWidth ||
                                            "-"}x{selectedStyle.originalSampleHeight ||
                                            "-"}</strong
                                    >
                                </div>
                            </section>
                        {/if}
                        {#if selectedStyle.kind === "header"}
                            <section>
                                <h3>绑定标题样式</h3>
                                {#if selectedStyle.sourceKind === "saved"}
                                    <CustomSelect
                                        className="style-binding-select detail-binding-select"
                                        value={resolveHeaderTitleStyle(
                                            selectedStyle,
                                        )?.id || ""}
                                        options={titleStyleOptions}
                                        on:change={(event) =>
                                            updateSelectedHeaderTitleBinding(
                                                event.detail,
                                            )}
                                    />
                                {:else}
                                    <div class="readonly-binding">
                                        {resolveHeaderTitleStyle(selectedStyle)
                                            ?.name || "默认标题样式"}
                                    </div>
                                {/if}
                            </section>
                        {/if}
                        {#if selectedStyle.replacementMode === "isolated-ellipsis"}
                            <section>
                                <h3>默认替换规则</h3>
                                <div class="readonly-binding">
                                    替换前后都有正文的单段孤立省略号
                                </div>
                            </section>
                        {/if}
                        {#if selectedStyle.markup}
                            <section>
                                <h3>XHTML</h3>
                                <pre>{selectedStyle.markup}</pre>
                            </section>
                        {/if}
                        <section>
                            <h3>CSS</h3>
                            <pre>{selectedStyle.css}</pre>
                        </section>
                        {#if copyMessage}
                            <p class="copy-message">{copyMessage}</p>
                        {/if}
                    </div>
                </div>
            {/if}
        </section>
    </main>
</div>

<style>
    .style-library-page {
        min-height: 100vh;
        height: 100vh;
        display: grid;
        grid-template-rows: minmax(0, 1fr);
        overflow: hidden;
        background: var(--color-canvas);
        color: var(--color-text);
    }

    .preview-head h2,
    .preview-head p,
    .interface-panel h2,
    .interface-panel p,
    .interface-preview h2,
    .interface-preview p {
        margin: 0;
    }

    .preview-head p,
    .interface-panel p,
    .interface-preview p {
        color: var(--color-muted);
        font-size: 13px;
        line-height: 1.55;
    }

    .library-workspace {
        min-height: 0;
        display: grid;
        grid-template-columns: minmax(260px, 320px) minmax(0, 1fr);
        overflow: hidden;
    }

    .style-sidebar {
        min-height: 0;
        display: grid;
        grid-template-rows: auto auto minmax(0, 1fr);
        border-right: 1px solid var(--color-border);
        background: var(--color-surface);
        overflow: hidden;
    }

    .mode-tabs,
    .sidebar-actions,
    .segmented {
        display: grid;
        gap: 6px;
    }

    .mode-tabs {
        grid-template-columns: repeat(2, 1fr);
        padding: 12px;
        border-bottom: 1px solid var(--color-border);
    }

    .mode-tabs button:last-child {
        grid-column: 1 / -1;
    }

    .sidebar-actions {
        grid-template-columns: repeat(2, 1fr);
        padding: 10px 12px;
        border-bottom: 1px solid var(--color-border);
    }

    .segmented {
        grid-template-columns: repeat(2, 1fr);
    }

    .segmented.three-way {
        grid-template-columns: repeat(3, 1fr);
    }

    button {
        height: var(--control-height);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        color: var(--color-text-soft);
        font-weight: 800;
        cursor: pointer;
    }

    button:hover {
        border-color: var(--color-accent);
        color: var(--color-accent-deep);
    }

    button:disabled {
        cursor: not-allowed;
        opacity: 0.48;
    }

    button.active,
    .style-row.active {
        border-color: var(--color-accent);
        background: var(--color-accent-soft);
        color: var(--color-accent-deep);
    }

    button.danger {
        border-color: color-mix(
            in srgb,
            var(--color-danger-soft) 92%,
            var(--color-danger)
        );
        color: var(--color-danger);
    }

    .style-list {
        min-height: 0;
        max-height: 100%;
        display: grid;
        align-content: start;
        gap: 8px;
        padding: 12px 12px 28px;
        overflow: auto;
        overscroll-behavior: contain;
    }

    .style-row {
        height: auto;
        min-height: 72px;
        display: grid;
        gap: 5px;
        padding: 10px;
        text-align: left;
    }

    .style-row span {
        font-size: 15px;
    }

    .style-row small {
        color: var(--color-muted);
        font-size: 12px;
        line-height: 1.45;
        font-weight: 700;
    }

    .preview-pane {
        min-width: 0;
        min-height: 0;
        display: grid;
        grid-template-rows: auto minmax(0, 1fr);
        overflow: hidden;
    }

    .preview-head {
        min-height: 72px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        padding: 12px 18px;
        border-bottom: 1px solid var(--color-border);
        background: var(--color-surface);
        box-sizing: border-box;
    }

    .preview-head h2,
    .interface-preview h2,
    .interface-panel h2 {
        font-size: 18px;
    }

    .preview-actions {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .preview-grid,
    .create-grid {
        min-height: 0;
        display: grid;
        grid-template-columns: minmax(360px, 48%) minmax(0, 1fr);
        overflow: hidden;
    }

    .create-grid {
        grid-template-columns: minmax(320px, 420px) minmax(0, 1fr);
    }

    .live-preview {
        min-height: 0;
        display: grid;
        place-items: center;
        padding: 18px;
        background: var(--color-border);
        overflow: hidden;
    }

    .live-preview iframe {
        width: min(100%, 360px, calc((100vh - 142px) * 360 / 700));
        height: auto;
        aspect-ratio: 360 / 700;
        display: block;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        box-shadow: var(--shadow-md);
        overflow: hidden;
    }

    .preview-empty {
        width: min(100%, 420px);
        min-height: 240px;
        display: grid;
        place-items: center;
        padding: 18px;
        border: 1px dashed var(--color-muted);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        color: var(--color-muted);
        font-weight: 800;
        text-align: center;
        box-sizing: border-box;
    }

    .style-detail,
    .create-form {
        min-width: 0;
        min-height: 0;
        display: grid;
        gap: 12px;
        padding: 18px;
        background: var(--color-surface-soft);
        overflow: auto;
    }

    .style-detail {
        align-content: start;
        overflow: auto;
    }

    .create-form {
        align-content: start;
        border-right: 1px solid var(--color-border);
    }

    .create-form label {
        display: grid;
        gap: 6px;
        color: var(--color-text-soft);
        font-size: 13px;
        font-weight: 800;
    }

    .create-form input,
    .create-form textarea {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        color: var(--color-text);
        font: inherit;
    }

    .create-form input {
        height: 36px;
        padding: 0 10px;
    }

    /* 只覆盖尺寸，颜色/阴影/圆角全部继承全局 token，避免与其它页面不同步 */
    :global(.style-binding-select) {
        width: min(100%, 360px);
    }

    :global(.detail-binding-select) {
        max-width: 360px;
    }

    .readonly-binding {
        width: min(100%, 360px);
        box-sizing: border-box;
        padding: 9px 10px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        color: var(--color-text-soft);
        font-size: 13px;
        font-weight: 800;
    }

    .create-form textarea {
        padding: 10px;
        resize: vertical;
        font-family:
            ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 12px;
        line-height: 1.55;
    }

    .file-input {
        display: none;
    }

    .file-row {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 8px;
        align-items: center;
    }

    .file-row span {
        min-width: 0;
        overflow: hidden;
        color: var(--color-muted);
        font-size: 12px;
        font-weight: 800;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .meta-grid {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 7px 10px;
        padding: 10px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        font-size: 12px;
    }

    .meta-grid.compact {
        max-width: 360px;
    }

    .meta-grid span {
        color: var(--color-muted);
        font-weight: 800;
    }

    .meta-grid strong {
        color: var(--color-text);
    }

    .form-message,
    .copy-message {
        margin: 0;
        color: var(--color-accent);
        font-weight: 800;
    }

    .form-message.error {
        color: var(--color-danger);
    }

    .style-detail section {
        min-width: 0;
    }

    .style-detail h3 {
        margin: 0 0 8px;
        font-size: 14px;
    }

    .selector-list {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }

    code,
    pre {
        font-family:
            ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
    }

    code {
        padding: 4px 7px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        color: var(--color-accent-deep);
        font-size: 12px;
    }

    pre {
        margin: 0;
        padding: 12px;
        height: 100%;
        min-height: 0;
        box-sizing: border-box;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        /* 代码块跟随主题：不再写死深色底，外层 .style-detail 是 surface-soft，
           这里用 surface 与代码标签同底，靠边框分隔 */
        background: var(--color-surface);
        color: var(--color-text);
        font-size: 12px;
        line-height: 1.55;
        overflow: auto;
        white-space: pre-wrap;
    }

    .interface-panel,
    .interface-preview {
        min-height: 0;
        display: grid;
        align-content: start;
        gap: 12px;
        padding: 16px;
        overflow: auto;
    }

    .interface-preview {
        grid-template-rows: auto auto minmax(0, 1fr);
    }

    .interface-list {
        display: grid;
        gap: 8px;
    }

    .interface-list div {
        display: grid;
        gap: 5px;
        padding: 10px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface-soft);
    }

    .interface-list strong {
        font-size: 13px;
    }

    .interface-list small {
        color: var(--color-muted);
        font-size: 12px;
        line-height: 1.45;
        font-weight: 700;
    }

    @media (max-width: 860px) {
        .library-workspace {
            grid-template-columns: 1fr;
            overflow: auto;
        }

        .style-sidebar,
        .preview-pane {
            overflow: visible;
        }

        .preview-grid,
        .create-grid {
            grid-template-columns: 1fr;
            overflow: visible;
        }

        .create-form {
            border-right: 0;
            border-bottom: 1px solid var(--color-border);
        }

        .live-preview iframe {
            width: min(100%, 360px, calc((100vh - 160px) * 360 / 700));
            height: auto;
        }
    }

    /* 手机外壳已由 app.css 把根容器压成填满剩余区域（绝对定位 + height:auto）。
       这里写 100dvh 会让内容比容器高一条底部导航，底部按钮被导航栏压住。 */
    :global(:root[data-tepub-layout="phone"]) .style-library-page {
        min-height: 0;
        height: 100%;
    }

    /* 窄屏媒体查询只到 860px，横屏手机（844px 有幸命中，但更宽的平板不命中）
       另说 —— 手机形态单列布局由上面的 max-width 分支给出，这里只补两项
       与宽度无关的：触摸命中区和安全区。 */

    /* 但「更宽的平板」不只是平板：iPhone 16 Pro Max 横屏 932×430、iPad 分屏
       都是 phone 形态却过不了 860px，于是拿到的是桌面两栏 + overflow:hidden。
       .library-workspace 实测 1401px 内容压进 377px，底部导航之上没有滚动入口，
       样式列表和预览下半截直接不可达。
       把窄屏那套单列规则按形态再挂一遍，与宽度无关。 */
    :global(
        :root[data-tepub-layout="phone"]
            .style-library-page
            .library-workspace
    ) {
        grid-template-columns: 1fr;
        overflow: auto;
    }

    :global(
        :root[data-tepub-layout="phone"]
            .style-library-page
            .style-sidebar
    ),
    :global(
        :root[data-tepub-layout="phone"] .style-library-page .preview-pane
    ) {
        overflow: visible;
    }

    :global(
        :root[data-tepub-layout="phone"] .style-library-page .preview-grid
    ),
    :global(
        :root[data-tepub-layout="phone"] .style-library-page .create-grid
    ) {
        grid-template-columns: 1fr;
        overflow: visible;
    }

    /* 不再在这里写 button 的 min-height：mobile.css 对工具页有一条广播规则
       （带两个 :not()，特异性 (0,5,1)），任何页面级的 40/44 都打不赢它。
       触控高度统一由那条广播（var(--tap-target)）决定。 */

    :global(:root[data-tepub-layout="phone"] .style-library-page input) {
        min-height: 40px;
        font-size: 16px;
    }

    /* 横屏时整页只剩 337px 高。.library-workspace 在窄屏分支里改成单列 +
       overflow:auto，但行高仍由 grid 自动分配 —— 两行各分到 168px，而
       里面的侧栏和预览各自有上千像素高，超出的部分被 .live-preview 的
       overflow:hidden 直接裁掉：预览框露出 48px、下面什么都没有。
       让行高只跟内容走，滚动交给 .library-workspace 自己的 overflow:auto。
       竖屏 844 高时同样修掉「预览框底部一条被切」的观感。 */
    :global(
        :root[data-tepub-layout="phone"] .style-library-page .library-workspace
    ) {
        grid-auto-rows: max-content;
    }

    /* 分类页签在手机上改成一行横滑。
       桌面是 2 列网格（5 个分类正好 3 行），竖屏忍一忍还行；横屏 390px 高
       时这 3 行吃掉 169px，等于还没看到样式列表就先没了 43% 的屏幕。
       改成 flex 后高度固定一行（按钮是 --control-height = 44px），
       宽出来的部分横向滚，和代码符号栏同一套做法。

       但竖屏 390 宽时 5 个页签一共 486px，第 5 个「接口」整个落在屏幕外，
       横向滚动条被 --hide-scrollbars 之外的真机上也不显眼 —— 用户会以为
       样式分类只有 4 个。竖屏有富余高度，直接折行；横屏那 390px 高度折行
       反而多吃 44px，仍然保持一行横滑（见下面 max-height 块）。 */
    :global(:root[data-tepub-layout="phone"] .style-library-page .mode-tabs) {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 8px 12px;
        overflow-x: auto;
        overscroll-behavior-x: contain;
    }

    /* 判据必须是「矮 + 宽」，不能用 orientation。
       app.html 设了 interactive-widget=resizes-content：竖屏弹软键盘会把布局
       视口压到 500 以下，此时高度 < 宽度，orientation 也跟着翻成 landscape
       （实测 375×367 命中，搜索框被压成 22px）。真横屏最窄也有 568px 宽，
       键盘态的竖屏手机只有 320–430px，min-width: 480px 才能把两者分开。 */
    @media (max-height: 500px) and (min-width: 480px) {
        :global(
            :root[data-tepub-layout="phone"] .style-library-page .mode-tabs
        ) {
            flex-wrap: nowrap;
        }
    }

    :global(
        :root[data-tepub-layout="phone"] .style-library-page .mode-tabs button
    ) {
        flex: 0 0 auto;
        /* 桌面那条 :last-child { grid-column: 1 / -1 } 在 flex 下不生效，
           但显式写回 auto，免得以后有人改回 grid 时又冒出整行按钮 */
        grid-column: auto;
        padding: 0 14px;
        white-space: nowrap;
    }

    /* 手机上进「新增」后，下面那份样式清单就成了噪音：
       它夹在「分类 → 浏览/新增」和新建表单之间，390×844 上要滚过
       十几条样式卡片才看得到输入框（实测滚动高度 1907px，表单在 1200px 之后）。
       新建态直接把清单收掉 —— 桌面两栏并排，清单和表单互不遮挡，保持原样。 */
    :global(
        :root[data-tepub-layout="phone"]
            .style-library-page.is-creating
            .style-list
    ) {
        display: none;
    }

    /* 新建面板在手机上只有一个「确认保存」，它原先挤在标题行右侧，
       被挤成 4 个字竖排。抬成一整行按钮，拇指够得着。 */
    :global(
        :root[data-tepub-layout="phone"]
            .style-library-page .preview-head
    ) {
        flex-wrap: wrap;
        gap: 8px;
    }

    :global(
        :root[data-tepub-layout="phone"]
            .style-library-page .preview-head > button
    ) {
        flex: 1 1 100%;
        min-height: var(--tap-target);
    }
</style>
