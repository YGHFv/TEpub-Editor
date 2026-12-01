<script lang="ts">
    /**
     * EPUB 阅读器。
     *
     * 每章一份独立文档，放进 sandbox iframe，解析方案和 EPUB 编辑器预览相同（见
     * $lib/reader/chapterDocument）。书的样式只作用在自己的文档里，不改写选择器，
     * 也不会污染别的标签页。
     *
     * 平移翻页：一次只放一章，翻页是移动 iframe 文档的 scrollLeft。
     * 滚动翻页：相邻几章的 iframe 上下排开，长到正文高度，滚动发生在外层。
     */
    import { onDestroy, onMount, tick } from "svelte";
    import { base } from "$app/paths";
    import { goto } from "$app/navigation";
    import { platform, type PlatformUnlisten } from "$lib/platform";
    import { cleanErrorMessage } from "$lib/toast";
    import { isPhoneLayout } from "$lib/clientProfile";
    import {
        loadAppSettings,
        resolveUiTheme,
        THEME_RESOLVED_EVENT,
    } from "$lib/appSettings";
    import { closeCurrentTab, usesMultiWindow } from "$lib/secondaryTabs";
    import { createEpubHolder, releaseEpub } from "$lib/epubCache";
    import {
        currentKeepAliveView,
        onlyWhenActive,
        titleSetter,
        viewUrl,
    } from "$lib/keepAlive/viewState";
    import ReaderTocNode from "$lib/ReaderTocNode.svelte";
    import CustomSelect from "$lib/CustomSelect.svelte";
    import { applyPaperTheme } from "$lib/epubPaperTheme";
    import { upsertBookStyle } from "$lib/epubEditor/safeContent";
    import { measureEpubContentHeight } from "$lib/epubEditor/contentHeight";
    import {
        READER_SETTINGS_KEY,
        readerBookmarksKey,
        readerProgressKey,
    } from "$lib/storageKeys";
    import { t } from "$lib/i18n.svelte";
    import {
        ChapterBuilder,
        resolveEpubPath,
        type BuiltChapter,
    } from "$lib/reader/chapterDocument";
    import {
        ChapterPane,
        firstVisibleText,
        themeTextPins,
        watchContentChanges,
        type BookEvents,
    } from "$lib/reader/chapterPane";
    import {
        bookProgressPercent,
        bookScaleCss,
        clampSpread,
        computePageLayout,
        countSpreads,
        footnoteCss,
        paginatedLayoutCss,
        parseSavedPosition,
        scrollLayoutCss,
        spreadFraction,
        spreadFromFraction,
        themeOverrideCss,
        type PageLayout,
    } from "$lib/reader/pageLayout";
    import {
        openReaderBook,
        type ReaderBook,
        type ReaderSpineEntry,
        type ReaderTocEntry,
    } from "$lib/reader/readerBook";
    import {
        bodyTextColor,
        DEFAULT_READER_SETTINGS,
        parseReaderSettings,
        type BodyTextTone,
        type ColumnLayout,
        type ReaderPageMode,
        type ThemePreset,
    } from "$lib/reader/readerSettings";

    const keepAliveView = currentKeepAliveView();
    // getContext 只能在组件初始化时读：把本页地址先取出来，onMount 里直接用
    const ownUrl = viewUrl();
    // 本视图实例的解压缓存持有权，卸载时据此释放（见 $lib/epubCache）
    const epubHolder = createEpubHolder();
    // 保活下 <title> 会被别的页面覆盖，标题统一交给视图宿主登记
    const setWindowTitle = titleSetter();
    // 隐藏的阅读器也一直挂着，不判当前视图的话会抢走可见页面的方向键
    const activeOnly = onlyWhenActive();

    // ===== 书 =====
    let bookSourcePath = ""; // 进度和书签用的稳定路径
    let book: ReaderBook | null = null;
    let builder: ChapterBuilder | null = null;
    let bookTitle = "";
    let spine: ReaderSpineEntry[] = [];
    let toc: ReaderTocEntry[] = [];
    $: setWindowTitle(bookTitle ? `${bookTitle} · ${t("阅读")}` : t("阅读"));

    let loading = true;
    let loadingSource = "正在解压 EPUB…";
    $: loadingMsg = t(loadingSource);
    let errorMsg = "";
    let unlistenPrepareStage: PlatformUnlisten | undefined;
    let destroyed = false;
    const bookLoadController = new AbortController();

    // ===== 设置（写入 localStorage） =====
    const defaults = DEFAULT_READER_SETTINGS;
    let columnLayout: ColumnLayout = defaults.columnLayout;
    let pageMode: ReaderPageMode = defaults.pageMode;
    let bookFontScale = defaults.bookFontScale;
    let fontSize = defaults.fontSize;
    let lineHeight = defaults.lineHeight;
    let paragraphSpacing = defaults.paragraphSpacing;
    let pageMarginH = defaults.pageMarginH;
    let pageMarginV = defaults.pageMarginV;
    let userFontFamily = defaults.userFontFamily;
    let useEpubFonts = defaults.useEpubFonts;
    let bodyTextTone: BodyTextTone = defaults.bodyTextTone;
    let bodyFontWeight = defaults.bodyFontWeight;
    let themePreset: ThemePreset = defaults.themePreset;
    let themePresetExplicit = defaults.themePresetExplicit;
    let customBgImage = defaults.customBgImage;
    let fullScreenNext = defaults.fullScreenNext;
    let wheelTurnPage = defaults.wheelTurnPage;
    let arrowTurnPage = defaults.arrowTurnPage;

    function loadSettings() {
        let raw: string | null = null;
        try {
            raw = localStorage.getItem(READER_SETTINGS_KEY);
        } catch {}
        const saved = parseReaderSettings(raw);
        columnLayout = saved.columnLayout;
        pageMode = saved.pageMode;
        bookFontScale = saved.bookFontScale;
        fontSize = saved.fontSize;
        lineHeight = saved.lineHeight;
        paragraphSpacing = saved.paragraphSpacing;
        pageMarginH = saved.pageMarginH;
        pageMarginV = saved.pageMarginV;
        userFontFamily = saved.userFontFamily;
        useEpubFonts = saved.useEpubFonts;
        bodyTextTone = saved.bodyTextTone;
        bodyFontWeight = saved.bodyFontWeight;
        themePreset = saved.themePreset;
        themePresetExplicit = saved.themePresetExplicit;
        customBgImage = saved.customBgImage;
        fullScreenNext = saved.fullScreenNext;
        wheelTurnPage = saved.wheelTurnPage;
        arrowTurnPage = saved.arrowTurnPage;
    }

    function persistSettings() {
        try {
            localStorage.setItem(
                READER_SETTINGS_KEY,
                JSON.stringify({
                    columnLayout,
                    pageMode,
                    bookFontScale,
                    fontSize,
                    lineHeight,
                    paragraphSpacing,
                    pageMarginH,
                    pageMarginV,
                    userFontFamily,
                    useEpubFonts,
                    bodyTextTone,
                    bodyFontWeight,
                    themePreset,
                    themePresetExplicit,
                    customBgImage,
                    fullScreenNext,
                    wheelTurnPage,
                    arrowTurnPage,
                }),
            );
        } catch {}
    }

    // ===== 书签 =====
    interface Bookmark {
        ch: number;
        sp: number;
        fraction?: number;
        /** 滚动模式下章内像素位置（比 fraction 精确，旧版存过同名字段） */
        scrollOffset?: number;
        title: string;
        preview: string;
        time: number;
    }
    let bookmarks: Bookmark[] = [];

    // ===== 工具栏 / 面板 =====
    type Panel =
        "" | "menu" | "toc" | "bookmarks" | "theme" | "typography" | "settings";
    let activePanel: Panel = "";

    // ===== 阅读位置 =====
    let currentChapterIdx = 0;
    let currentSpread = 0;
    let totalSpreads = 1;
    /** 章节内进度：重排后页数会变，按比例才能回到原来读到的地方 */
    let chapterFraction = 0;
    /** 滚动模式下当前章内像素偏移，比 fraction 精确，给书签去重/跳转用 */
    let currentScrollOffset = 0;

    $: chapterTitle =
        currentChapterIdx > 0
            ? spine[currentChapterIdx]?.title ||
              t("第 {index} 节", { index: currentChapterIdx + 1 })
            : "";
    // 章节首屏留给头图和章节标题，状态栏不压在上面
    $: isChapterFirstPage =
        pageMode === "scroll" ? chapterFraction < 0.005 : currentSpread === 0;
    $: chapterRemaining = Math.max(0, totalSpreads - currentSpread - 1);
    $: progressPercent = bookProgressPercent(
        spine.map((entry) => entry.size),
        currentChapterIdx,
        chapterFraction,
    );
    $: isBookmarked = bookmarks.some(
        (mark) =>
            mark.ch === currentChapterIdx &&
            samePlace(mark, currentSpread, chapterFraction, currentScrollOffset),
    );

    function samePlace(
        mark: Bookmark,
        spread: number,
        fraction: number,
        scrollOffset: number,
    ) {
        if (pageMode === "paginated") {
            return mark.fraction === undefined
                ? mark.sp === spread
                : spreadFromFraction(mark.fraction, totalSpreads) === spread;
        }
        // 滚动模式：优先按 fraction 比；旧版留下的书签可能只有 scrollOffset（没有 fraction），
        // 回退到像素比较，否则那些旧书签永远判为「未加书签」，能重复添加
        if (mark.fraction !== undefined) {
            return Math.abs(mark.fraction - fraction) < 0.01;
        }
        if (mark.scrollOffset !== undefined) {
            return Math.abs(mark.scrollOffset - scrollOffset) < 120;
        }
        return false;
    }

    // ===== DOM 引用 =====
    let appEl: HTMLDivElement;
    let frameEl: HTMLElement;
    let viewportEl: HTMLDivElement;
    let tocPanelEl: HTMLDivElement | null = null;

    let nowStr = "";
    let clockTimer: ReturnType<typeof setInterval> | null = null;
    function tickClock() {
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, "0");
        nowStr = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    }

    $: appStyle = `--rd-bg-image:${
        customBgImage ? `url("${customBgImage.replace(/"/g, '\\"')}")` : "none"
    };`;

    // ===== 排版引擎 =====
    interface Place {
        spread?: number;
        fraction?: number;
        fragment?: string;
        end?: boolean;
        /** 旧版滚动进度存的是章内像素 */
        pixels?: number;
    }

    const LAYOUT_STYLE_ID = "tepub-reader-layout";
    const THEME_STYLE_ID = "tepub-reader-theme";
    const PINS_STYLE_ID = "tepub-reader-pins";
    const HTML_CACHE_LIMIT = 8;
    // 滚动模式下 iframe 和章节一样高，fixed 的脚注弹层会跑到整章中间，
    // 改成贴在当前可见区域上（变量在点击的那一刻写入）
    const SCROLL_FOOTNOTE_CSS = `
.tepub-footnote-backdrop {
  position: absolute !important; inset: auto 0 auto 0 !important;
  top: var(--rd-visible-top, 0) !important;
  height: var(--rd-visible-height, 100vh) !important;
}
.tepub-footnote-dialog { max-height: 88% !important; }`;

    let panes: ChapterPane[] = [];
    let layout: PageLayout | null = null;
    let navToken = 0;
    /** 刚跳转过来、用户还没动过：字体晚到重排后要回到这个位置 */
    let settlePlace: Place | null = null;
    let appDark = false;
    let appPalette = loadAppSettings().uiPalette;
    /** 窗口尺寸变过、但当下算不了版式（还在加载 / 视图被隐藏）：等能算时补一次 */
    let layoutDirty = false;
    let progressKey = "";
    let neighborsBusy = false;
    let navInFlight = 0;
    let resizeObserver: ResizeObserver | null = null;
    let resizeFrame = 0;
    let scrollSaveTimer: ReturnType<typeof setTimeout> | null = null;
    const htmlCache = new Map<number, Promise<BuiltChapter>>();
    const paneWatchers = new WeakMap<ChapterPane, () => void>();

    // 原书主题完全按书的样式显示，配了自定义背景图时就要盖掉书的底色
    $: bookStyled = themePreset === "book" && !customBgImage;
    $: paperDark = bookStyled ? appDark : themePreset === "dark";

    function setLoadingMessage(message: string) {
        loadingSource = message;
    }

    function errorChapterHtml(path: string) {
        const safePath = path.replace(
            /[<>&]/g,
            (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c] ?? c,
        );
        return `<!doctype html><html><body><p>${t("章节加载失败")}：${safePath}</p></body></html>`;
    }

    function chapterHtml(index: number): Promise<string> {
        const cached = htmlCache.get(index);
        if (cached) {
            htmlCache.delete(index);
            htmlCache.set(index, cached);
            return cached.then((built) => built.html);
        }
        const pending = builder!
            .build(spine[index].path)
            .catch((error: unknown): BuiltChapter => {
                if (!destroyed)
                    console.warn("章节加载失败:", spine[index].path, error);
                htmlCache.delete(index);
                return { html: errorChapterHtml(spine[index].path), assets: [] };
            });
        htmlCache.set(index, pending);
        while (htmlCache.size > HTML_CACHE_LIMIT) {
            const evicted = htmlCache.keys().next().value as number;
            const entry = htmlCache.get(evicted)!;
            htmlCache.delete(evicted);
            // 章节的 blob（图片/字体）跟着缓存条目一起归还，否则 keep-alive 下永不回收。
            // 在屏的章节一定在缓存里（上限 8 > 同屏最多 3 章），不会把正在显示的图释放掉
            void entry.then((built) => builder?.release(built.assets));
        }
        return pending.then((built) => built.html);
    }

    /** 空闲时把下一章先准备好，翻页不用等读文件 */
    function prefetchAround(index: number) {
        const run = () => {
            if (destroyed || !builder) return;
            if (index + 1 < spine.length) void chapterHtml(index + 1);
        };
        if (typeof requestIdleCallback === "function") {
            requestIdleCallback(run, { timeout: 1500 });
        } else {
            setTimeout(run, 200);
        }
    }

    function refreshLayout() {
        if (!viewportEl) return;
        layout = computePageLayout({
            width: viewportEl.clientWidth,
            height: viewportEl.clientHeight,
            marginRatioH: pageMarginH,
            marginRatioV: pageMarginV,
            twoColumns: columnLayout === "double" && pageMode === "paginated",
        });
    }

    function styleDocument(doc: Document, pane: ChapterPane) {
        if (!layout) return;
        const scheme = paperDark ? "dark" : "light";
        const colors = getComputedStyle(appEl);
        const theme = bookStyled
            ? bookScaleCss(bookFontScale)
            : themeOverrideCss({
                  fontSize,
                  lineHeight,
                  paragraphSpacing,
                  bodyColor: bodyTextColor(themePreset, bodyTextTone),
                  bodyWeight: bodyFontWeight,
                  userFont: userFontFamily,
                  useBookFonts: useEpubFonts,
              });
        upsertBookStyle(
            doc,
            LAYOUT_STYLE_ID,
            pageMode === "paginated"
                ? paginatedLayoutCss(layout)
                : scrollLayoutCss(layout),
        );
        upsertBookStyle(
            doc,
            THEME_STYLE_ID,
            [
                // 和 iframe 元素的配色方案不一致时，浏览器会给书页垫一层不透明底色
                `html { color-scheme: ${scheme} !important; }`,
                theme,
                footnoteCss(
                    colors.getPropertyValue("--rd-bg").trim(),
                    colors.getPropertyValue("--rd-text").trim(),
                ),
                pageMode === "scroll" ? SCROLL_FOOTNOTE_CSS : "",
            ].join("\n"),
        );
        pane.iframe.style.colorScheme = scheme;
        applyPaperTheme(doc, bookStyled && appDark);
        // 主题规则生效之后才量得出书自己定的颜色
        // 先清空上一次的结果，否则量到的是上一个主题钉上去的颜色，全都算黑白灰
        upsertBookStyle(doc, PINS_STYLE_ID, "");
        upsertBookStyle(
            doc,
            PINS_STYLE_ID,
            bookStyled
                ? ""
                : themeTextPins(
                      doc,
                      bodyTextColor(themePreset, bodyTextTone),
                      themePreset === "dark",
                  ),
        );
    }

    function scrollerOf(doc: Document): Element {
        return doc.scrollingElement ?? doc.documentElement;
    }

    function findFragment(doc: Document, fragment: string): Element | null {
        let id = fragment;
        try {
            id = decodeURIComponent(fragment);
        } catch {}
        return doc.getElementById(id);
    }

    // ----- 平移翻页 -----
    function showSpread(doc: Document, spread: number) {
        if (!layout) return;
        doc.body.style.setProperty(
            "left",
            `${-spread * layout.spreadWidth}px`,
            "important",
        );
    }

    function placePaginated(pane: ChapterPane, place: Place) {
        const doc = pane.doc;
        if (!doc || !layout) return;
        // 先归位再量：位移会改变 scrollWidth 和元素坐标
        showSpread(doc, 0);
        const total = countSpreads(scrollerOf(doc).scrollWidth, layout);
        let spread = 0;
        if (place.end) {
            spread = total - 1;
        } else if (place.fragment) {
            const target = findFragment(doc, place.fragment);
            if (target) {
                const x = target.getBoundingClientRect().left;
                spread = clampSpread(Math.floor(x / layout.spreadWidth), total);
            }
        } else if (place.fraction !== undefined) {
            spread = spreadFromFraction(place.fraction, total);
        } else if (place.spread !== undefined) {
            spread = clampSpread(place.spread, total);
        }
        totalSpreads = total;
        currentSpread = spread;
        chapterFraction = spreadFraction(spread, total);
        showSpread(doc, spread);
    }

    // ----- 滚动翻页 -----
    function fitPaneHeight(pane: ChapterPane) {
        const body = pane.doc?.body;
        if (!body) return;
        const before = pane.iframe.offsetHeight;
        const top = viewportEl.scrollTop;
        // 还没排进文档流的 iframe 是绝对定位在顶部的，不算「在视口上方」
        const aboveViewport =
            !pane.iframe.classList.contains("rd-frame-pending") &&
            pane.iframe.offsetTop + before <= top;
        // 书里 100vh、100% 的高度跟着 iframe 走，先放回一屏高再量，
        // 否则每量一次就涨一截
        pane.iframe.style.height = `${viewportEl.clientHeight}px`;
        const next = Math.ceil(measureEpubContentHeight(body));
        pane.iframe.style.height = `${next}px`;
        // 中途缩矮时滚动位置可能被浏览器截断，这里写回去；
        // 视口上方的章节变高了，内容不能跟着往下跑
        viewportEl.scrollTop = aboveViewport ? top + next - before : top;
    }

    function placeScroll(pane: ChapterPane, place: Place) {
        const doc = pane.doc;
        if (!doc) return;
        const height = pane.iframe.offsetHeight;
        let offset = 0;
        if (place.fragment) {
            const target = findFragment(doc, place.fragment);
            if (target) offset = target.getBoundingClientRect().top;
        } else if (place.fraction !== undefined) {
            offset = place.fraction * height;
        } else if (place.pixels !== undefined) {
            offset = place.pixels;
        } else if (place.end) {
            offset = Math.max(0, height - viewportEl.clientHeight);
        } else if (place.spread) {
            offset = place.spread * viewportEl.clientHeight;
        }
        viewportEl.scrollTop = pane.iframe.offsetTop + offset;
        syncScrollPosition();
    }

    function syncScrollPosition() {
        if (pageMode !== "scroll" || !panes.length) return;
        const top = viewportEl.scrollTop;
        const pane =
            panes.find(
                (item) =>
                    item.iframe.offsetTop + item.iframe.offsetHeight > top,
            ) ?? panes[panes.length - 1];
        currentChapterIdx = pane.chapter;
        const offsetInPane = top - pane.iframe.offsetTop;
        currentScrollOffset = Math.max(0, offsetInPane);
        chapterFraction = Math.max(
            0,
            Math.min(1, offsetInPane / Math.max(1, pane.iframe.offsetHeight)),
        );
    }

    function dropPane(pane: ChapterPane) {
        paneWatchers.get(pane)?.();
        paneWatchers.delete(pane);
        pane.destroy();
    }

    function watchPane(pane: ChapterPane, doc: Document) {
        const stopWatching = watchContentChanges(doc, () =>
            onContentChanged(pane),
        );
        // 书页文档自己不该滚动（Tab 切到别的列里的链接时浏览器会自动滚过去），
        // 一滚就和 body 的位移叠加，整页错位
        const scroller = scrollerOf(doc);
        const resetScroll = () => scroller.scrollTo(0, 0);
        doc.addEventListener("scroll", resetScroll);
        paneWatchers.set(pane, () => {
            stopWatching();
            doc.removeEventListener("scroll", resetScroll);
        });
    }

    /** 字体、图片晚到：页数和章节高度都可能变 */
    function onContentChanged(pane: ChapterPane) {
        if (destroyed || !panes.includes(pane) || !layout) return;
        if (pageMode === "paginated") {
            placePaginated(pane, currentPlace());
            return;
        }
        fitPaneHeight(pane);
        if (settlePlace && pane.chapter === currentChapterIdx) {
            placeScroll(pane, settlePlace);
        }
    }

    function currentPlace(): Place {
        return settlePlace ?? { fraction: chapterFraction };
    }

    async function loadPane(
        index: number,
        token: number,
        before: Element | null = null,
    ): Promise<ChapterPane | null> {
        const html = await chapterHtml(index);
        if (token !== navToken || destroyed) return null;
        if (before && before.parentNode !== viewportEl) return null;
        const pane = new ChapterPane(viewportEl, paneEvents, before);
        pane.iframe.classList.add("rd-frame-pending");
        const doc = await pane.load(html, index);
        if (token !== navToken || destroyed) {
            pane.destroy();
            return null;
        }
        styleDocument(doc, pane);
        return pane;
    }

    async function goToChapter(index: number, place: Place = {}) {
        if (!builder || index < 0 || index >= spine.length) return;
        const token = ++navToken;
        navInFlight += 1;
        let pane: ChapterPane | null = null;
        try {
            pane = await loadPane(index, token);
        } finally {
            navInFlight -= 1;
        }
        if (!pane) return;
        // 新章节排好版才撤掉旧的，翻章不闪白
        for (const old of panes) dropPane(old);
        panes = [pane];
        settlePlace = place;
        currentChapterIdx = index;
        if (pageMode === "paginated") {
            placePaginated(pane, place);
            pane.iframe.classList.remove("rd-frame-pending");
        } else {
            fitPaneHeight(pane);
            pane.iframe.classList.remove("rd-frame-pending");
            placeScroll(pane, place);
        }
        watchPane(pane, pane.doc!);
        saveProgress();
        prefetchAround(index);
        if (pageMode === "scroll") void ensureNeighbors();
    }

    /** 滚动模式：快到边上时补相邻章节，离远了就卸掉，内存只放几章 */
    async function ensureNeighbors() {
        if (
            neighborsBusy ||
            navInFlight ||
            pageMode !== "scroll" ||
            !panes.length
        ) {
            return;
        }
        neighborsBusy = true;
        const token = navToken;
        try {
            const screen = viewportEl.clientHeight;
            const first = panes[0];
            const last = panes[panes.length - 1];
            const bottom = viewportEl.scrollTop + screen;
            const contentEnd = last.iframe.offsetTop + last.iframe.offsetHeight;
            if (
                contentEnd - bottom < screen * 1.5 &&
                last.chapter + 1 < spine.length
            ) {
                const pane = await loadPane(last.chapter + 1, token);
                if (!pane) return;
                if (!panes.includes(last)) {
                    pane.destroy();
                    return;
                }
                panes = [...panes, pane];
                fitPaneHeight(pane);
                pane.iframe.classList.remove("rd-frame-pending");
                watchPane(pane, pane.doc!);
            } else if (viewportEl.scrollTop < screen && first.chapter > 0) {
                const pane = await loadPane(
                    first.chapter - 1,
                    token,
                    first.iframe,
                );
                if (!pane) return;
                if (!panes.includes(first)) {
                    pane.destroy();
                    return;
                }
                panes = [pane, ...panes];
                const anchor = viewportEl.scrollTop;
                fitPaneHeight(pane);
                pane.iframe.classList.remove("rd-frame-pending");
                viewportEl.scrollTop = anchor + pane.iframe.offsetHeight;
                watchPane(pane, pane.doc!);
            } else {
                return;
            }
            trimPanes();
        } finally {
            neighborsBusy = false;
            // 被跳转打断时，跳转那边发起的补章节已被 busy 挡掉。短章节撑不满一屏
            // 也就没有滚动事件，不补一次下面就一直是空的
            if (token !== navToken)
                queueMicrotask(() => void ensureNeighbors());
        }
        syncScrollPosition();
        void ensureNeighbors();
    }

    /**
     * 只卸掉离视口很远的章节。距离要比上面补章节的阈值大得多，
     * 否则一屏放得下好几章的短章节书会一边加载一边卸载，停不下来。
     */
    function trimPanes() {
        const screen = viewportEl.clientHeight;
        while (panes.length > 3) {
            const first = panes[0];
            const height = first.iframe.offsetHeight;
            if (
                first.iframe.offsetTop + height >=
                viewportEl.scrollTop - screen * 4
            ) {
                break;
            }
            dropPane(first);
            panes = panes.slice(1);
            viewportEl.scrollTop -= height;
        }
        while (panes.length > 3) {
            const last = panes[panes.length - 1];
            if (last.iframe.offsetTop <= viewportEl.scrollTop + screen * 5)
                break;
            dropPane(last);
            panes = panes.slice(0, -1);
        }
    }

    /** 版式或主题变了：所有在屏文档重新套样式，再回到原来读到的地方 */
    async function relayoutAll() {
        if (!panes.length || !viewportEl) return;
        const place = currentPlace();
        await tick();
        refreshLayout();
        for (const pane of panes) {
            if (pane.doc) styleDocument(pane.doc, pane);
        }
        const current =
            panes.find((pane) => pane.chapter === currentChapterIdx) ??
            panes[0];
        if (pageMode === "paginated") {
            placePaginated(current, place);
        } else {
            for (const pane of panes) fitPaneHeight(pane);
            placeScroll(current, place);
        }
        saveProgress();
    }

    // ===== 导航 =====
    function applySpread() {
        const doc = panes[0]?.doc;
        if (!doc || !layout) return;
        showSpread(doc, currentSpread);
        chapterFraction = spreadFraction(currentSpread, totalSpreads);
        saveProgress();
    }

    function userMoved() {
        settlePlace = null;
    }

    function scrollByScreen(direction: 1 | -1) {
        userMoved();
        viewportEl.scrollTop += direction * (viewportEl.clientHeight - 40);
    }

    function nextPage() {
        if (pageMode === "scroll") return scrollByScreen(1);
        userMoved();
        if (currentSpread + 1 < totalSpreads) {
            currentSpread += 1;
            applySpread();
        } else if (navInFlight === 0 && currentChapterIdx + 1 < spine.length) {
            // 跨章要等落地：currentChapterIdx 在 goToChapter 结束前还是旧值，
            // 加载中连点会算出同一个目标章，第二次 ++navToken 把第一次作废 ——
            // 落点就变得看缓存命中与否，不可预测。加载中直接忽略跨章输入。
            void goToChapter(currentChapterIdx + 1, { spread: 0 });
        }
    }

    function prevPage() {
        if (pageMode === "scroll") return scrollByScreen(-1);
        userMoved();
        if (currentSpread > 0) {
            currentSpread -= 1;
            applySpread();
        } else if (navInFlight === 0 && currentChapterIdx > 0) {
            void goToChapter(currentChapterIdx - 1, { end: true });
        }
    }

    function navigateLink(rawHref: string, chapter: number) {
        const href = rawHref.trim();
        if (!href || /^javascript:/i.test(href)) return;
        if (/^(?:https?:|mailto:|tel:)/i.test(href)) {
            void platform.openExternal(href);
            return;
        }
        const hashAt = href.indexOf("#");
        const pathPart = hashAt >= 0 ? href.slice(0, hashAt) : href;
        const fragment = hashAt >= 0 ? href.slice(hashAt + 1) : "";
        const here = spine[chapter]?.path ?? "";
        const target = pathPart ? resolveEpubPath(here, pathPart) : here;
        const index = spine.findIndex((entry) => entry.path === target);
        if (index < 0) return;
        // 已经在屏上的章节不用重新载入；锚点不存在就当没点，不要跳回章首
        const open = panes.find((pane) => pane.chapter === index);
        if (open?.doc && fragment) {
            if (!findFragment(open.doc, fragment)) return;
            userMoved();
            currentChapterIdx = index;
            if (pageMode === "paginated") placePaginated(open, { fragment });
            else placeScroll(open, { fragment });
            saveProgress();
            return;
        }
        userMoved();
        void goToChapter(index, fragment ? { fragment } : { spread: 0 });
    }

    const paneEvents: BookEvents = {
        onLink: navigateLink,
        onTap: handleTap,
        onKey: handleKey,
        onWheel: handleWheel,
        onInteract: userMoved,
        onBeforeClick(doc, iframe) {
            if (pageMode !== "scroll") return;
            const root = doc.documentElement;
            const top = viewportEl.scrollTop - iframe.offsetTop;
            root.style.setProperty("--rd-visible-top", `${Math.max(0, top)}px`);
            root.style.setProperty(
                "--rd-visible-height",
                `${viewportEl.clientHeight}px`,
            );
        },
    };

    function handleTap(xRatio: number) {
        if (activePanel) {
            activePanel = "";
            return;
        }
        if (fullScreenNext) {
            nextPage();
            return;
        }
        if (xRatio < 0.33) prevPage();
        else if (xRatio > 0.67) nextPage();
        else activePanel = "menu";
    }

    function handleKey(event: KeyboardEvent) {
        if (!activeOnly() || event.defaultPrevented) return;
        if (activePanel) {
            if (event.key === "Escape") activePanel = "";
            return;
        }
        if (event.key === "Escape") {
            void back();
            return;
        }
        if (event.key === "Enter") {
            activePanel = "menu";
            return;
        }
        if (!arrowTurnPage) return;
        const scrolling = pageMode === "scroll";
        const key = event.key;
        if (
            key === "PageUp" ||
            key === "ArrowUp" ||
            (key === "ArrowLeft" && !scrolling)
        ) {
            event.preventDefault();
            prevPage();
        } else if (
            key === "PageDown" ||
            key === "ArrowDown" ||
            key === " " ||
            (key === "ArrowRight" && !scrolling)
        ) {
            event.preventDefault();
            nextPage();
        } else if (key === "Home") {
            event.preventDefault();
            userMoved();
            void goToChapter(0, { spread: 0 });
        } else if (key === "End") {
            event.preventDefault();
            userMoved();
            void goToChapter(spine.length - 1, { end: true });
        } else if (key === "+" || key === "=") {
            event.preventDefault();
            changeFont(1);
        } else if (key === "-") {
            event.preventDefault();
            changeFont(-1);
        }
    }

    // 触摸板细滚不能每一格都翻页，累积够了才算一次
    let wheelAccum = 0;
    let wheelTimer: ReturnType<typeof setTimeout> | null = null;
    function handleWheel(event: WheelEvent) {
        if (pageMode === "scroll") userMoved();
        if (!activeOnly() || pageMode !== "paginated" || activePanel) return;
        if (!wheelTurnPage) return;
        event.preventDefault();
        wheelAccum += event.deltaY;
        if (Math.abs(wheelAccum) >= 50) {
            if (wheelAccum > 0) nextPage();
            else prevPage();
            wheelAccum = 0;
        }
        if (wheelTimer) clearTimeout(wheelTimer);
        wheelTimer = setTimeout(() => (wheelAccum = 0), 200);
    }

    function onViewportScroll() {
        if (pageMode !== "scroll" || destroyed || !panes.length) return;
        syncScrollPosition();
        void ensureNeighbors();
        if (!scrollSaveTimer) {
            scrollSaveTimer = setTimeout(() => {
                scrollSaveTimer = null;
                saveProgress();
            }, 300);
        }
    }

    // ===== 进度 =====
    function saveProgress() {
        if (!progressKey || !panes.length) return;
        try {
            localStorage.setItem(
                progressKey,
                JSON.stringify({
                    ch: currentChapterIdx,
                    sp: pageMode === "paginated" ? currentSpread : 0,
                    fraction: chapterFraction,
                    ...(pageMode === "scroll" ? { mode: "scroll" } : {}),
                }),
            );
        } catch {}
    }

    function migrateLegacyReaderKeys(processedPath: string) {
        if (!processedPath || processedPath === bookSourcePath) return;
        try {
            for (const keyOf of [readerProgressKey, readerBookmarksKey]) {
                const legacy = localStorage.getItem(keyOf(processedPath));
                if (
                    legacy !== null &&
                    !localStorage.getItem(keyOf(bookSourcePath))
                ) {
                    localStorage.setItem(keyOf(bookSourcePath), legacy);
                }
            }
        } catch {}
    }

    async function loadBook() {
        if (destroyed) return;
        try {
            const opened = await openReaderBook(
                bookSourcePath,
                setLoadingMessage,
                epubHolder,
                bookLoadController.signal,
            );
            // The component can disappear between the promise resolving and this continuation.
            if (destroyed) {
                releaseEpub(opened.epubPath, epubHolder);
                return;
            }
            book = opened;
            builder = new ChapterBuilder(book.io);
            bookTitle = book.title;
            spine = book.spine;
            toc = book.toc;
            migrateLegacyReaderKeys(book.epubPath);
            loadBookmarks();
            progressKey = readerProgressKey(bookSourcePath);
            let saved: string | null = null;
            try {
                saved = localStorage.getItem(progressKey);
            } catch {}
            const start = parseSavedPosition(saved, spine.length);
            setLoadingMessage("渲染…");
            await tick();
            if (destroyed) return;
            refreshLayout();
            // 上面刚按当前尺寸量过，加载期间 ResizeObserver 记下的脏标记已经过期
            layoutDirty = false;
            await goToChapter(
                start.chapter,
                start.fraction !== null
                    ? { fraction: start.fraction }
                    : start.pixels !== undefined && pageMode === "scroll"
                      ? { pixels: start.pixels }
                      : { spread: start.spread },
            );
        } catch (error) {
            if (destroyed) return;
            console.error(error);
            // 手机形态才剥掉「Error: 」前缀（和 toastError 同一口径）
            errorMsg = isPhoneLayout()
                ? cleanErrorMessage(String(error))
                : String(error);
        } finally {
            loading = false;
            // 加载期间（含 goToChapter 落地前）窗口尺寸变过：现在能算了，补一次版式。
            // 视图若此刻被隐藏，留给激活回调补算（keepAliveView.isActive 分支）
            if (
                !destroyed &&
                layoutDirty &&
                (!keepAliveView || keepAliveView.isActive())
            ) {
                layoutDirty = false;
                void relayoutAll();
            }
        }
    }

    // ===== 排版设置 =====
    function applyTypography(mutate: () => void) {
        mutate();
        persistSettings();
        void relayoutAll();
    }

    function changeFont(delta: number) {
        applyTypography(() => {
            if (bookStyled) {
                bookFontScale = Math.max(
                    70,
                    Math.min(200, bookFontScale + delta * 5),
                );
            } else {
                fontSize = Math.max(12, Math.min(36, fontSize + delta));
            }
        });
    }
    function changeLineHeight(delta: number) {
        applyTypography(() => {
            lineHeight = Math.max(
                1.2,
                Math.min(2.6, +(lineHeight + delta).toFixed(2)),
            );
        });
    }
    function changeParagraphSpacing(delta: number) {
        applyTypography(() => {
            paragraphSpacing = Math.max(
                0,
                Math.min(2.5, +(paragraphSpacing + delta).toFixed(2)),
            );
        });
    }
    function changeMarginH(delta: number) {
        applyTypography(() => {
            pageMarginH = Math.max(
                0,
                Math.min(0.18, +(pageMarginH + delta).toFixed(3)),
            );
        });
    }
    function changeMarginV(delta: number) {
        applyTypography(() => {
            pageMarginV = Math.max(
                0,
                Math.min(0.1, +(pageMarginV + delta).toFixed(3)),
            );
        });
    }
    function setUserFontFamily(family: string) {
        applyTypography(() => (userFontFamily = family));
    }
    function setBodyTextTone(tone: BodyTextTone) {
        applyTypography(() => (bodyTextTone = tone));
    }
    function setBodyFontWeight(weight: number) {
        applyTypography(() => (bodyFontWeight = weight));
    }
    function setEpubFonts(enable: boolean) {
        applyTypography(() => (useEpubFonts = enable));
    }
    function setColumnLayout(next: ColumnLayout) {
        applyTypography(() => (columnLayout = next));
    }

    function setPageMode(next: ReaderPageMode) {
        if (next === pageMode) return;
        const place: Place = { fraction: chapterFraction };
        const chapter = currentChapterIdx;
        pageMode = next;
        persistSettings();
        settlePlace = null;
        void tick().then(() => {
            refreshLayout();
            return goToChapter(chapter, place);
        });
    }

    function setTheme(preset: ThemePreset) {
        themePreset = preset;
        themePresetExplicit = true;
        customBgImage = "";
        persistSettings();
        void relayoutAll();
    }

    function pickCustomBg() {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.onchange = () => {
            const file = input.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                customBgImage = String(reader.result || "");
                persistSettings();
                void relayoutAll();
            };
            reader.readAsDataURL(file);
        };
        input.click();
    }

    function clearCustomBg() {
        customBgImage = "";
        persistSettings();
        void relayoutAll();
    }

    // ===== 书签 =====
    function bookmarkKey() {
        return readerBookmarksKey(bookSourcePath);
    }
    function loadBookmarks() {
        try {
            const parsed = JSON.parse(
                localStorage.getItem(bookmarkKey()) || "[]",
            );
            if (Array.isArray(parsed)) {
                bookmarks = parsed.filter(
                    (mark) =>
                        mark &&
                        typeof mark.ch === "number" &&
                        typeof mark.sp === "number",
                );
            }
        } catch {}
    }
    function saveBookmarks() {
        try {
            localStorage.setItem(bookmarkKey(), JSON.stringify(bookmarks));
        } catch {}
    }
    function addBookmark() {
        // 同位置不重复添加（旧版有这道守卫；只靠按钮 disabled 不够 —— 滚动模式下
        // 轻微滚动就会让 fraction 越过 0.01 阈值，同一屏能连加两条）
        if (
            bookmarks.some(
                (mark) =>
                    mark.ch === currentChapterIdx &&
                    samePlace(
                        mark,
                        currentSpread,
                        chapterFraction,
                        currentScrollOffset,
                    ),
            )
        ) {
            return;
        }
        const pane = panes.find((item) => item.chapter === currentChapterIdx);
        const top = pageMode === "scroll" ? currentScrollOffset : 0;
        const preview = pane?.doc ? firstVisibleText(pane.doc, top) : "";
        bookmarks = [
            {
                ch: currentChapterIdx,
                sp: pageMode === "paginated" ? currentSpread : 0,
                fraction: chapterFraction,
                ...(pageMode === "scroll"
                    ? { scrollOffset: currentScrollOffset }
                    : {}),
                title:
                    spine[currentChapterIdx]?.title ||
                    t("第 {index} 节", { index: currentChapterIdx + 1 }),
                preview,
                time: Date.now(),
            },
            ...bookmarks,
        ];
        saveBookmarks();
    }
    function removeBookmark(index: number) {
        bookmarks = bookmarks.filter((_, i) => i !== index);
        saveBookmarks();
    }
    function gotoBookmark(mark: Bookmark) {
        activePanel = "";
        userMoved();
        // 滚动模式的旧书签可能只有 scrollOffset（像素级，比 sp*视口高 精确）
        const place: Place =
            mark.fraction !== undefined
                ? { fraction: mark.fraction }
                : mark.scrollOffset !== undefined
                  ? { pixels: mark.scrollOffset }
                  : { spread: mark.sp };
        void goToChapter(mark.ch, place);
    }
    function formatBookmarkTime(time: number) {
        const date = new Date(time);
        const pad = (n: number) => String(n).padStart(2, "0");
        return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    // ===== 工具栏 =====
    function gotoTocEntry(index: number, fragment?: string) {
        activePanel = "";
        userMoved();
        void goToChapter(index, fragment ? { fragment } : { spread: 0 });
    }

    function tabClick(name: Panel) {
        activePanel = activePanel === name ? "" : name;
        if (activePanel !== "toc") return;
        // 打开目录时把当前章节滚到中间，省得在长目录里找
        void tick().then(() => {
            const row =
                tocPanelEl?.querySelector<HTMLElement>('[data-current="1"]');
            if (!row || !tocPanelEl) return;
            const rowRect = row.getBoundingClientRect();
            const panelRect = tocPanelEl.getBoundingClientRect();
            tocPanelEl.scrollTop +=
                rowRect.top -
                panelRect.top -
                (panelRect.height - rowRect.height) / 2;
        });
    }

    function onFrameClick(event: MouseEvent) {
        if (event.target !== event.currentTarget) return;
        const rect = frameEl.getBoundingClientRect();
        handleTap((event.clientX - rect.left) / rect.width);
    }

    function onFrameKeydown(event: KeyboardEvent) {
        if (event.target !== event.currentTarget) return;
        // 焦点在阅读区本身时，Enter/Space 唤起或收起工具栏（沿用旧版语义），不翻页。
        // 正文 iframe 内的按键走另一条路径（ChapterPane 的 onKey），仍是翻页
        const key = event.key;
        if (key === "Enter" || key === " ") {
            event.preventDefault();
            activePanel = activePanel ? "" : "menu";
            return;
        }
        handleKey(event);
    }

    async function back() {
        // 同窗口模式没有独立窗口可关：摘掉自己的标签，跳到上一个标签
        if (!usesMultiWindow()) {
            const remaining = closeCurrentTab();
            await goto(remaining?.href || `${base}/`);
            return;
        }
        if (platform.isTauri) {
            try {
                await platform.closeCurrentWindow();
                return;
            } catch {}
        }
        window.history.back();
    }

    // ===== 生命周期 =====
    function syncAppTheme() {
        const settings = loadAppSettings();
        appDark = resolveUiTheme(settings.uiTheme) === "dark";
        appPalette = settings.uiPalette;
    }

    function onAppThemeChanged() {
        const before = appDark;
        const beforePalette = appPalette;
        syncAppTheme();
        // 原书预设的脚注颜色写在 iframe 内，配色变化时也要更新。
        // 其它预设不依赖全局配色；无关 storage 事件仍不触发重排。
        if (appDark !== before || (bookStyled && appPalette !== beforePalette))
            void relayoutAll();
    }

    function onWindowKeydown(event: KeyboardEvent) {
        // 焦点在阅读区域时已由 onFrameKeydown 处理，两边都执行会一次翻两页
        if (event.target === frameEl) return;
        // 回车和空格留给获得焦点的控件，不然点一下按钮还会多翻一页
        const control = (event.target as Element | null)?.closest?.(
            "button, input, select, textarea, a",
        );
        if (control && (event.key === "Enter" || event.key === " ")) return;
        handleKey(event);
    }

    function onWindowWheel(event: WheelEvent) {
        if (frameEl?.contains(event.target as Node)) handleWheel(event);
    }

    let stopActivation: (() => void) | undefined;

    onMount(() => {
        loadSettings();
        syncAppTheme();
        tickClock();
        clockTimer = setInterval(tickClock, 30 * 1000);

        window.addEventListener("tepub-settings-updated", onAppThemeChanged);
        window.addEventListener(THEME_RESOLVED_EVENT, onAppThemeChanged);
        window.addEventListener("storage", onAppThemeChanged);
        window.addEventListener("keydown", onWindowKeydown);
        window.addEventListener("wheel", onWindowWheel, { passive: false });

        stopActivation = keepAliveView?.onActivationChange((active) => {
            if (!active) {
                saveProgress();
                return;
            }
            // 隐藏期间窗口尺寸变了：补算一次版式
            if (layoutDirty) {
                layoutDirty = false;
                void relayoutAll();
            }
        });

        resizeObserver = new ResizeObserver(() => {
            // 还没渲染出章节（首次观察、或正在加载）与视图隐藏时都算不了版式：
            // 记下脏标记，等 goToChapter 落地 / 视图切回来再补算。
            // 以前加载中直接 return 不记标记，加载期间拖窗口会让首屏按旧尺寸排版，
            // 之后没人补算，得用户再动一次窗口或改字号才恢复。
            if (!panes.length || loading) {
                layoutDirty = true;
                return;
            }
            if (keepAliveView && !keepAliveView.isActive()) {
                layoutDirty = true;
                return;
            }
            if (resizeFrame) cancelAnimationFrame(resizeFrame);
            resizeFrame = requestAnimationFrame(() => {
                resizeFrame = 0;
                const previous = layout;
                refreshLayout();
                if (
                    !previous ||
                    !layout ||
                    previous.width !== layout.width ||
                    previous.height !== layout.height
                ) {
                    void relayoutAll();
                }
            });
        });
        resizeObserver.observe(frameEl);

        // 保活模式下读本视图自己的地址：全局 page.url 会随别的标签跳转而变。
        // URLSearchParams 已经解码过，不能再解一次，否则含 %20 的真实文件名会坏
        bookSourcePath = ownUrl.searchParams.get("file") || "";
        if (!bookSourcePath) {
            errorMsg = t("未提供 EPUB 文件路径");
            loading = false;
            return;
        }
        platform
            .listen<{ epubPath: string; message: string }>(
                "epub-prepare-stage",
                (event) => {
                    if (loading) setLoadingMessage(event.payload.message);
                },
            )
            .then((unlisten) => {
                if (destroyed) unlisten();
                else unlistenPrepareStage = unlisten;
            })
            .catch((error) => {
                if (!destroyed)
                    console.warn("EPUB preparation listener failed:", error);
            })
            .then(() => {
                if (!destroyed) void loadBook();
            });
    });

    onDestroy(() => {
        destroyed = true;
        bookLoadController.abort();
        navToken += 1;
        saveProgress();
        stopActivation?.();
        window.removeEventListener("tepub-settings-updated", onAppThemeChanged);
        window.removeEventListener(THEME_RESOLVED_EVENT, onAppThemeChanged);
        window.removeEventListener("storage", onAppThemeChanged);
        window.removeEventListener("keydown", onWindowKeydown);
        window.removeEventListener("wheel", onWindowWheel);
        if (clockTimer) clearInterval(clockTimer);
        if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
        if (wheelTimer) clearTimeout(wheelTimer);
        if (resizeFrame) cancelAnimationFrame(resizeFrame);
        resizeObserver?.disconnect();
        unlistenPrepareStage?.();
        for (const pane of panes) dropPane(pane);
        panes = [];
        htmlCache.clear();
        builder?.dispose();
        builder = null;
        // 摘掉解压缓存持有权，最后一个持有者走了后端才删解压目录
        if (book) releaseEpub(book.epubPath, epubHolder);
    });
</script>

<svelte:head>
    <!-- 保活时这条会被别的页面覆盖，真正的标题登记在视图宿主里（见脚本） -->
    <title>{bookTitle ? `${bookTitle} · ${t("阅读")}` : t("阅读")}</title>
</svelte:head>

<div
    class="rd-app"
    data-page-mode={pageMode}
    data-theme={customBgImage ? "custom" : themePreset}
    bind:this={appEl}
    style={appStyle}
>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
        class="rd-frame"
        bind:this={frameEl}
        role="application"
        aria-label={t("EPUB 阅读区域")}
        tabindex="0"
        on:click={onFrameClick}
        on:keydown={onFrameKeydown}
    >
        {#if loading}
            <div class="rd-loading">{loadingMsg}</div>
        {:else if errorMsg}
            <div class="rd-error">
                <p>{t("加载失败")}</p>
                <pre>{errorMsg}</pre>
            </div>
        {/if}
        <!-- 章节 iframe 由脚本创建，放在这里（见 ChapterPane） -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
            class="rd-viewport"
            bind:this={viewportEl}
            on:scroll={onViewportScroll}
            on:wheel={() => {
                if (pageMode === "scroll") userMoved();
            }}
            on:pointerdown={() => {
                if (pageMode === "scroll") userMoved();
            }}
            on:click={onFrameClick}
        ></div>
    </div>

    <!-- 四角的常驻信息。章节首屏不显示顶部两项，留给头图和章节标题 -->
    {#if !loading && !errorMsg}
        {#if chapterTitle && !isChapterFirstPage}
            <div class="rd-corner rd-corner-tl" title={chapterTitle}>
                {chapterTitle}
            </div>
        {/if}
        {#if pageMode === "paginated" && !isChapterFirstPage}
            <div class="rd-corner rd-corner-tr">
                {t("本章剩余 {count} 页", { count: chapterRemaining })}
            </div>
        {/if}
        <div class="rd-corner rd-corner-bl">{nowStr}</div>
        <!-- 平移模式给章内页码（旧版这里是全书页码，新架构每章独立 iframe 拿不到全书列数）；
             滚动模式没有页的概念，仍给百分比 -->
        <div class="rd-corner rd-corner-br">
            {pageMode === "paginated"
                ? `${currentSpread + 1} / ${totalSpreads}`
                : progressPercent.toFixed(1) + "%"}
        </div>
    {/if}

    <!-- 底部工具栏：5 tab + 当前面板内容 -->
    {#if !loading && !errorMsg}
        <div class="rd-tools" class:open={!!activePanel}>
            <!-- 当前面板（位于 tab 条上方） -->
            {#if activePanel === "toc"}
                <div class="rd-panel rd-panel-toc" bind:this={tocPanelEl}>
                    <div class="rd-panel-title">{t("目录")}</div>
                    <div class="rd-toc-list">
                        {#each toc as node}
                            <ReaderTocNode
                                {node}
                                {currentChapterIdx}
                                level={0}
                                onSelect={gotoTocEntry}
                            />
                        {/each}
                    </div>
                </div>
            {:else if activePanel === "bookmarks"}
                <div class="rd-panel rd-panel-bookmarks">
                    <div class="rd-panel-title">
                        {t("书签")}
                        <button
                            class="rd-mini-btn"
                            class:active={isBookmarked}
                            on:click={() =>
                                isBookmarked ? null : addBookmark()}
                            disabled={isBookmarked}
                            >{t(
                                isBookmarked ? "已添加" : "+ 添加当前位置",
                            )}</button
                        >
                    </div>
                    {#if bookmarks.length === 0}
                        <div class="rd-empty">
                            {t('暂无书签。点击上方"+ 添加当前位置"。')}
                        </div>
                    {:else}
                        <div class="rd-bookmarks-list">
                            {#each bookmarks as b, i}
                                <div class="rd-bookmark-row">
                                    <button
                                        class="rd-bookmark-main"
                                        on:click={() => gotoBookmark(b)}
                                    >
                                        <div class="rd-bookmark-title">
                                            {b.title}
                                        </div>
                                        {#if b.preview}
                                            <div class="rd-bookmark-preview">
                                                {b.preview}
                                            </div>
                                        {/if}
                                        <div class="rd-bookmark-time">
                                            {formatBookmarkTime(b.time)}
                                        </div>
                                    </button>
                                    <button
                                        class="rd-mini-btn rd-bookmark-del"
                                        on:click={() => removeBookmark(i)}
                                        title={t("删除")}>×</button
                                    >
                                </div>
                            {/each}
                        </div>
                    {/if}
                </div>
            {:else if activePanel === "theme"}
                <div class="rd-panel rd-panel-theme">
                    <div class="rd-panel-title">{t("主题")}</div>
                    <div class="rd-theme-grid">
                        <button
                            class="rd-theme-chip rd-theme-book"
                            class:active={themePreset === "book" &&
                                !customBgImage}
                            on:click={() => setTheme("book")}
                            ><span>{t("原书")}</span></button
                        >
                        <button
                            class="rd-theme-chip rd-theme-paper"
                            class:active={themePreset === "paper" &&
                                !customBgImage}
                            on:click={() => setTheme("paper")}
                            ><span>{t("纸张")}</span></button
                        >
                        <button
                            class="rd-theme-chip rd-theme-eye"
                            class:active={themePreset === "eye" &&
                                !customBgImage}
                            on:click={() => setTheme("eye")}
                            ><span>{t("护眼")}</span></button
                        >
                        <button
                            class="rd-theme-chip rd-theme-sepia"
                            class:active={themePreset === "sepia" &&
                                !customBgImage}
                            on:click={() => setTheme("sepia")}
                            ><span>{t("羊皮")}</span></button
                        >
                        <button
                            class="rd-theme-chip rd-theme-snow"
                            class:active={themePreset === "snow" &&
                                !customBgImage}
                            on:click={() => setTheme("snow")}
                            ><span>{t("雪白")}</span></button
                        >
                        <button
                            class="rd-theme-chip rd-theme-dark"
                            class:active={themePreset === "dark" &&
                                !customBgImage}
                            on:click={() => setTheme("dark")}
                            ><span>{t("暗夜")}</span></button
                        >
                    </div>
                    <div class="rd-row">
                        <button class="rd-secondary" on:click={pickCustomBg}
                            >{t("更换背景图…")}</button
                        >
                        <button
                            class="rd-secondary"
                            disabled={!customBgImage}
                            on:click={clearCustomBg}>{t("恢复默认")}</button
                        >
                    </div>
                    {#if customBgImage}
                        <div class="rd-row rd-tip">
                            {t("已应用自定义背景图")}
                        </div>
                    {/if}
                </div>
            {:else if activePanel === "typography"}
                <div class="rd-panel rd-panel-typography">
                    <div class="rd-panel-title">{t("排版")}</div>

                    {#if bookStyled}
                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("缩放")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() => changeFont(-1)}
                                    disabled={bookFontScale <= 70}>A−</button
                                >
                                <span class="rd-font-val">{bookFontScale}%</span
                                >
                                <button
                                    on:click={() => changeFont(+1)}
                                    disabled={bookFontScale >= 200}>A+</button
                                >
                            </div>
                        </div>
                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("左右")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() => changeMarginH(-0.01)}
                                    disabled={pageMarginH <= 0}>−</button
                                >
                                <span class="rd-font-val"
                                    >{Math.round(pageMarginH * 100)}%</span
                                >
                                <button
                                    on:click={() => changeMarginH(+0.01)}
                                    disabled={pageMarginH >= 0.18}>+</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("上下")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() => changeMarginV(-0.01)}
                                    disabled={pageMarginV <= 0}>−</button
                                >
                                <span class="rd-font-val"
                                    >{Math.round(pageMarginV * 100)}%</span
                                >
                                <button
                                    on:click={() => changeMarginV(+0.01)}
                                    disabled={pageMarginV >= 0.1}>+</button
                                >
                            </div>
                        </div>

                        <div class="rd-tip">
                            {t(
                                "原书主题按书自带的样式显示。要调整字体、行距和字色，请换用其它主题。",
                            )}
                        </div>
                    {:else}
                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("字号")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() => changeFont(-1)}
                                    disabled={fontSize <= 12}>A−</button
                                >
                                <span class="rd-font-val">{fontSize}</span>
                                <button
                                    on:click={() => changeFont(+1)}
                                    disabled={fontSize >= 36}>A+</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("行距")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() => changeLineHeight(-0.1)}
                                    disabled={lineHeight <= 1.2}>−</button
                                >
                                <span class="rd-font-val"
                                    >{lineHeight.toFixed(2)}</span
                                >
                                <button
                                    on:click={() => changeLineHeight(+0.1)}
                                    disabled={lineHeight >= 2.6}>+</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("段距")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() =>
                                        changeParagraphSpacing(-0.1)}
                                    disabled={paragraphSpacing <= 0}>−</button
                                >
                                <span class="rd-font-val"
                                    >{paragraphSpacing.toFixed(2)}</span
                                >
                                <button
                                    on:click={() =>
                                        changeParagraphSpacing(+0.1)}
                                    disabled={paragraphSpacing >= 2.5}>+</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("字色")}</span>
                            <div class="rd-segctrl">
                                <button
                                    class:active={bodyTextTone === "theme"}
                                    on:click={() => setBodyTextTone("theme")}
                                    >{t("主题")}</button
                                >
                                <button
                                    class:active={bodyTextTone === "deep"}
                                    on:click={() => setBodyTextTone("deep")}
                                    >{t("加深")}</button
                                >
                                <button
                                    class:active={bodyTextTone === "black"}
                                    on:click={() => setBodyTextTone("black")}
                                    >{t("黑字")}</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("字重")}</span>
                            <div class="rd-segctrl">
                                <button
                                    class:active={bodyFontWeight === 400}
                                    on:click={() => setBodyFontWeight(400)}
                                    >{t("常规")}</button
                                >
                                <button
                                    class:active={bodyFontWeight === 500}
                                    on:click={() => setBodyFontWeight(500)}
                                    >{t("适中")}</button
                                >
                                <button
                                    class:active={bodyFontWeight === 600}
                                    on:click={() => setBodyFontWeight(600)}
                                    >{t("加粗")}</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("左右")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() => changeMarginH(-0.01)}
                                    disabled={pageMarginH <= 0}>−</button
                                >
                                <span class="rd-font-val"
                                    >{Math.round(pageMarginH * 100)}%</span
                                >
                                <button
                                    on:click={() => changeMarginH(+0.01)}
                                    disabled={pageMarginH >= 0.18}>+</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("上下")}</span>
                            <div class="rd-segctrl">
                                <button
                                    on:click={() => changeMarginV(-0.01)}
                                    disabled={pageMarginV <= 0}>−</button
                                >
                                <span class="rd-font-val"
                                    >{Math.round(pageMarginV * 100)}%</span
                                >
                                <button
                                    on:click={() => changeMarginV(+0.01)}
                                    disabled={pageMarginV >= 0.1}>+</button
                                >
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("字体")}</span>
                            <div class="rd-segctrl rd-font-picker">
                                <CustomSelect
                                    value={userFontFamily}
                                    options={[
                                        { value: "", label: t("默认（衬线）") },
                                        {
                                            value: "Source Han Sans SC",
                                            label: t("思源黑体"),
                                        },
                                        {
                                            value: "Microsoft YaHei",
                                            label: t("微软雅黑"),
                                        },
                                        {
                                            value: "PingFang SC",
                                            label: t("苹方"),
                                        },
                                        { value: "SimSun", label: t("宋体") },
                                        { value: "KaiTi", label: t("楷体") },
                                        {
                                            value: "FangSong",
                                            label: t("仿宋"),
                                        },
                                        {
                                            value: "Source Han Serif SC",
                                            label: t("思源宋体"),
                                        },
                                    ]}
                                    ariaLabel={t("阅读字体")}
                                    on:change={(event) =>
                                        setUserFontFamily(event.detail)}
                                />
                            </div>
                        </div>

                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("EPUB 字体")}</span>
                            <div class="rd-segctrl">
                                <button
                                    class:active={useEpubFonts}
                                    on:click={() => setEpubFonts(true)}
                                    >{t("启用")}</button
                                >
                                <button
                                    class:active={!useEpubFonts}
                                    on:click={() => setEpubFonts(false)}
                                    >{t("禁用")}</button
                                >
                            </div>
                        </div>
                    {/if}
                </div>
            {:else if activePanel === "settings"}
                <div class="rd-panel rd-panel-settings">
                    <div class="rd-panel-title">{t("设置")}</div>

                    <div class="rd-set-row">
                        <span class="rd-set-label">{t("翻页样式")}</span>
                        <div class="rd-segctrl">
                            <button
                                class:active={pageMode === "paginated"}
                                on:click={() => setPageMode("paginated")}
                                >{t("平移翻页")}</button
                            >
                            <button
                                class:active={pageMode === "scroll"}
                                on:click={() => setPageMode("scroll")}
                                >{t("滚动翻页")}</button
                            >
                        </div>
                    </div>

                    {#if pageMode === "paginated"}
                        <div class="rd-set-row">
                            <span class="rd-set-label">{t("列布局")}</span>
                            <div class="rd-segctrl">
                                <button
                                    class:active={columnLayout === "single"}
                                    on:click={() => setColumnLayout("single")}
                                    >{t("单列")}</button
                                >
                                <button
                                    class:active={columnLayout === "double"}
                                    on:click={() => setColumnLayout("double")}
                                    >{t("双列")}</button
                                >
                            </div>
                        </div>
                    {/if}

                    <div class="rd-set-row rd-toggle-row">
                        <span class="rd-set-label">{t("全屏下一页")}</span>
                        <label class="rd-switch">
                            <input
                                type="checkbox"
                                bind:checked={fullScreenNext}
                                on:change={persistSettings}
                            />
                            <span class="rd-switch-slider"></span>
                        </label>
                    </div>

                    <div class="rd-set-row rd-toggle-row">
                        <span class="rd-set-label">{t("滚轮翻页")}</span>
                        <label class="rd-switch">
                            <input
                                type="checkbox"
                                bind:checked={wheelTurnPage}
                                on:change={persistSettings}
                            />
                            <span class="rd-switch-slider"></span>
                        </label>
                    </div>

                    <div class="rd-set-row rd-toggle-row">
                        <span class="rd-set-label">{t("方向键翻页")}</span>
                        <label class="rd-switch">
                            <input
                                type="checkbox"
                                bind:checked={arrowTurnPage}
                                on:change={persistSettings}
                            />
                            <span class="rd-switch-slider"></span>
                        </label>
                    </div>
                </div>
            {/if}

            <!-- 5 tab 横条 -->
            <div class="rd-tabs">
                <button
                    class:active={activePanel === "toc"}
                    on:click={() => tabClick("toc")}
                >
                    <span class="rd-tab-icon">≡</span><span class="rd-tab-label"
                        >{t("目录")}</span
                    >
                </button>
                <button
                    class:active={activePanel === "bookmarks"}
                    on:click={() => tabClick("bookmarks")}
                >
                    <span class="rd-tab-icon">❑</span><span class="rd-tab-label"
                        >{t("书签")}</span
                    >
                </button>
                <button
                    class:active={activePanel === "theme"}
                    on:click={() => tabClick("theme")}
                >
                    <span class="rd-tab-icon">◐</span><span class="rd-tab-label"
                        >{t("主题")}</span
                    >
                </button>
                <button
                    class:active={activePanel === "typography"}
                    on:click={() => tabClick("typography")}
                >
                    <span class="rd-tab-icon">A</span><span class="rd-tab-label"
                        >{t("排版")}</span
                    >
                </button>
                <button
                    class:active={activePanel === "settings"}
                    on:click={() => tabClick("settings")}
                >
                    <span class="rd-tab-icon">⚙</span><span class="rd-tab-label"
                        >{t("设置")}</span
                    >
                </button>
            </div>
        </div>
    {/if}
</div>

<style>
    /* ================================================================
     主题（CSS 变量）：默认 paper；其他通过 [data-theme=...] 切换。
     用户自定义背景图通过 --rd-bg-image 注入到 .rd-app::before 层。
     ================================================================ */
    .rd-app {
        --rd-bg: #e9e3d3;
        --rd-bg-soft: #efe9da;
        --rd-text: #443f37;
        --rd-text-soft: #8a8576;
        --rd-accent: #7c5a3a;
        --rd-border: rgba(124, 90, 58, 0.18);
        --rd-tools-bg: rgba(233, 227, 211, 0.96);
        --rd-on-accent: #ffffff;
    }
    /* 原书：页面底色和控件都跟应用主题走，书页显示书自己的样式 */
    .rd-app[data-theme="book"] {
        --rd-bg: var(--color-paper);
        --rd-bg-soft: var(--color-surface-soft);
        --rd-text: var(--color-text);
        --rd-text-soft: var(--color-muted);
        --rd-accent: var(--color-accent);
        --rd-on-accent: var(--color-accent-contrast);
        --rd-border: var(--color-border);
        --rd-tools-bg: var(--color-surface);
    }
    .rd-app[data-theme="eye"] {
        --rd-bg: #cce8cf;
        --rd-bg-soft: #d8eedb;
        --rd-text: #2f4633;
        --rd-text-soft: #678a6c;
        --rd-accent: #3f7a4f;
        --rd-border: rgba(63, 122, 79, 0.22);
        --rd-tools-bg: rgba(204, 232, 207, 0.96);
    }
    .rd-app[data-theme="sepia"] {
        --rd-bg: #f4ecd8;
        --rd-bg-soft: #fbf5e3;
        --rd-text: #5c4a32;
        --rd-text-soft: #8a7755;
        --rd-accent: #b07c4c;
        --rd-border: rgba(176, 124, 76, 0.22);
        --rd-tools-bg: rgba(244, 236, 216, 0.96);
    }
    .rd-app[data-theme="snow"] {
        --rd-bg: #ffffff;
        --rd-bg-soft: #f3f4f6;
        --rd-text: #1f2937;
        --rd-text-soft: #6b7280;
        --rd-accent: #385c8a;
        --rd-border: rgba(56, 92, 138, 0.18);
        --rd-tools-bg: var(--color-surface);
    }
    /* 暗夜主题的底色对齐应用深色画布（--color-canvas 深色值 #1b1a18）。
       原先用 #1c1c1c，从界面跳进阅读器会像换了个应用 */
    .rd-app[data-theme="dark"] {
        --rd-bg: #1b1a18;
        --rd-bg-soft: #201f1c;
        --rd-text: #e4e3df;
        --rd-text-soft: #a19e99;
        --rd-accent: #c69658;
        --rd-border: rgba(198, 150, 88, 0.24);
        --rd-tools-bg: rgba(27, 26, 24, 0.96);
        --rd-on-accent: #1b1a18;
    }
    .rd-app {
        position: fixed;
        inset: 0;
        background: var(--rd-bg);
        color: var(--rd-text);
        overflow: hidden;
    }
    .rd-app::before {
        /* 用户自定义背景图层，透过透明的 iframe 显示 */
        content: "";
        position: absolute;
        inset: 0;
        background-image: var(--rd-bg-image, none);
        background-size: cover;
        background-position: center;
        background-repeat: no-repeat;
        pointer-events: none;
        z-index: 0;
    }
    .rd-frame {
        position: absolute;
        inset: 0;
        overflow: hidden;
        z-index: 1;
    }
    .rd-viewport {
        position: absolute;
        inset: 0;
        overflow: hidden;
        /* 章节高度和滚动位置都由脚本维护，浏览器的滚动锚定会多调一次 */
        overflow-anchor: none;
    }
    .rd-app[data-page-mode="scroll"] .rd-viewport {
        overflow-x: hidden;
        overflow-y: auto;
        scrollbar-width: thin;
        scrollbar-color: var(--rd-text-soft) transparent;
    }
    .rd-viewport :global(.rd-chapter-frame) {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
        background: transparent;
    }
    .rd-app[data-page-mode="paginated"]
        .rd-viewport
        :global(.rd-chapter-frame) {
        position: absolute;
        inset: 0;
    }
    /* 还在排版的章节不可见，也不占文档流；不能用 display:none，那样量不出尺寸 */
    .rd-viewport :global(.rd-frame-pending) {
        position: absolute;
        inset: 0;
        visibility: hidden;
    }
    .rd-loading,
    .rd-error {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        color: var(--rd-text-soft);
        gap: 12px;
        pointer-events: none;
        z-index: 2;
    }
    .rd-error pre {
        max-width: 640px;
        background: color-mix(in srgb, var(--rd-text) 8%, transparent);
        padding: 8px 12px;
        border-radius: var(--radius-xs);
        font-size: 12px;
        white-space: pre-wrap;
        word-break: break-all;
    }

    /* ================================================================
     4 个角的常驻信息 overlay
     ================================================================ */
    .rd-corner {
        position: absolute;
        z-index: 10;
        color: var(--rd-text-soft);
        font-size: 12px;
        padding: 6px 12px;
        pointer-events: none;
        max-width: 50%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.02em;
        opacity: 0.85;
    }
    /* 滚动模式下正文会从状态栏底下滚过，垫一层底，不然字压字 */
    .rd-app[data-page-mode="scroll"] .rd-corner {
        padding: 2px 8px;
        border-radius: var(--radius-xs);
        background: color-mix(in srgb, var(--rd-bg) 88%, transparent);
        opacity: 1;
    }
    .rd-corner-tl {
        top: 8px;
        left: 12px;
        text-align: left;
    }
    .rd-corner-tr {
        top: 8px;
        right: 12px;
        text-align: right;
    }
    .rd-corner-bl {
        bottom: 8px;
        left: 12px;
        text-align: left;
    }
    .rd-corner-br {
        bottom: 8px;
        right: 12px;
        text-align: right;
    }

    /* ================================================================
     底部工具栏（5 tab 横条 + 上方面板）
     ================================================================ */
    .rd-tools {
        position: absolute;
        bottom: 0;
        left: 0;
        right: 0;
        z-index: 20;
        display: flex;
        flex-direction: column;
        /*
      之前用半透明 + backdrop-filter blur(6px) 实现"磨砂"效果，但工具栏
      底下垫着整本书的 DOM（几千~几万节点），每帧浏览器都要对工具栏
      下方做高斯模糊 —— 唤起/点击都因此肉眼可见地卡。改用纯不透明
      背景：视觉上仍是浮层效果，但不再触发 backdrop-filter 重渲染，
      点击和动画都瞬时响应。
    */
        background: var(--rd-bg);
        color: var(--rd-text);
        border-top: 1px solid var(--rd-border);
        /*
      v3（2026/05）— 性能修：原 box-shadow `0 -4px 16px` 在 transform 动画
      帧里会把工具栏上方 16px 区域反复重绘，而那 16px 正盖在巨大的 .rd-page
      （几十万 px 宽）之上 —— 用户感受到的"工具栏巨卡"就是这块阴影模糊
      的代价。改成只在工具栏自身的 layer 内部加一条细线（border-top）+ 极小
      偏移阴影，画面变化区域不再扩散到外层 paint。
      contain: layout style — 把 toolbar 的 reflow / 样式失效隔离在自己的
      子树里，下方书页不会被 toolbar 状态切换牵连重排。
    */
        box-shadow: 0 -1px 0 var(--rd-border);
        contain: layout style;
        transition: transform 0.15s ease-out;
        /* 让 transform 走 GPU 合成层，避免落入软件路径；显式 translate3d 启动 */
        will-change: transform;
        transform: translate3d(0, 100%, 0);
    }
    .rd-tools.open {
        transform: translate3d(0, 0, 0);
    }
    /* 工具栏未打开时仍要露出 5 tab 条供唤起？不 —— 用户要"唤起的工具栏"，
     即默认隐藏，点击中部唤起。所以默认完全隐藏到屏幕外。 */
    .rd-tools:not(.open) {
        pointer-events: none;
    }
    /* 但需要一个"中部点击唤起"的视觉提示？暂不加，保持极简。 */

    .rd-tabs {
        display: flex;
        border-top: 1px solid var(--rd-border);
    }
    .rd-tabs button {
        flex: 1;
        background: transparent;
        border: 0;
        color: var(--rd-text-soft);
        padding: 10px 0;
        cursor: pointer;
        font-size: 12px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        transition:
            color 0.15s,
            background 0.15s;
    }
    .rd-tabs button:hover {
        color: var(--rd-accent);
        background: color-mix(in srgb, var(--rd-text) 8%, transparent);
    }
    .rd-tabs button.active {
        color: var(--rd-accent);
    }
    .rd-tabs button.active::after {
        content: "";
        position: absolute;
        width: 24px;
        height: 2px;
        background: var(--rd-accent);
        border-radius: var(--radius-xs);
        margin-top: 36px;
    }
    .rd-tab-icon {
        font-size: 16px;
        line-height: 1;
    }
    .rd-tab-label {
        font-size: 11px;
    }

    /* 面板（每个 tab 唤起的内容区域） */
    .rd-panel {
        padding: 14px 18px 12px;
        max-height: 50vh;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .rd-panel-title {
        font-size: 13px;
        color: var(--rd-text-soft);
        margin-bottom: 4px;
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .rd-set-row {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .rd-toggle-row {
        justify-content: space-between;
    }
    .rd-set-label {
        width: 80px;
        color: var(--rd-text-soft);
        font-size: 13px;
        flex-shrink: 0;
    }
    .rd-segctrl {
        flex: 1;
        display: flex;
        gap: 6px;
        align-items: center;
    }
    .rd-segctrl button {
        flex: 1;
        background: transparent;
        border: 1px solid var(--rd-border);
        color: var(--rd-text);
        padding: 6px 10px;
        border-radius: var(--radius-xs);
        cursor: pointer;
        font-size: 13px;
        transition:
            background 0.15s,
            color 0.15s,
            border-color 0.15s;
    }
    .rd-segctrl button:hover {
        background: color-mix(in srgb, var(--rd-text) 8%, transparent);
    }
    .rd-segctrl button.active {
        background: var(--rd-accent);
        color: var(--rd-on-accent);
        border-color: var(--rd-accent);
    }
    .rd-segctrl button:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }
    .rd-font-val {
        min-width: 48px;
        text-align: center;
        font-variant-numeric: tabular-nums;
    }
    .rd-font-picker :global(.custom-select) {
        flex: 1;
        min-width: 0;
    }
    .rd-font-picker :global(.custom-select-trigger) {
        background: var(--rd-bg-soft);
        color: var(--rd-text);
        border: 1px solid var(--rd-border);
        font-size: 13px;
    }

    .rd-row {
        display: flex;
        gap: 8px;
        align-items: center;
    }
    .rd-tip {
        color: var(--rd-text-soft);
        font-size: 12px;
    }
    .rd-secondary {
        background: var(--rd-bg-soft);
        border: 1px solid var(--rd-border);
        color: var(--rd-text);
        padding: 6px 12px;
        border-radius: var(--radius-xs);
        cursor: pointer;
        font-size: 13px;
        flex: 1;
    }
    .rd-secondary:hover {
        background: color-mix(in srgb, var(--rd-text) 8%, transparent);
    }
    .rd-secondary:disabled {
        opacity: 0.45;
        cursor: not-allowed;
    }

    /* 目录（多级，由 ReaderTocNode 递归渲染；此处只管外层容器布局） */
    .rd-toc-list {
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    /* 主题色板 */
    .rd-theme-grid {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: 8px;
    }
    .rd-theme-chip {
        height: 60px;
        border: 2px solid transparent;
        border-radius: var(--radius-sm);
        cursor: pointer;
        color: inherit;
        font-size: 12px;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        padding-bottom: 6px;
        transition:
            border-color 0.15s,
            transform 0.15s;
    }
    .rd-theme-chip:hover {
        transform: translateY(-2px);
    }
    .rd-theme-chip.active {
        border-color: var(--rd-accent);
    }
    .rd-theme-book {
        background: var(--color-paper);
        color: var(--color-text);
        border-color: var(--color-border);
    }
    .rd-theme-paper {
        background: #e9e3d3;
        color: #443f37;
    }
    .rd-theme-eye {
        background: #cce8cf;
        color: #2f4633;
    }
    .rd-theme-sepia {
        background: #f4ecd8;
        color: #5c4a32;
    }
    .rd-theme-snow {
        background: #ffffff;
        color: #1f2937;
        border-color: #e5e7eb;
    }
    .rd-theme-dark {
        background: #1b1a18;
        color: #e4e3df;
    }

    /* 书签 */
    .rd-empty {
        color: var(--rd-text-soft);
        font-size: 13px;
        text-align: center;
        padding: 20px 0;
    }
    .rd-bookmarks-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .rd-bookmark-row {
        display: flex;
        align-items: stretch;
        gap: 6px;
        border: 1px solid var(--rd-border);
        border-radius: var(--radius-xs);
        overflow: hidden;
        background: color-mix(in srgb, var(--rd-text) 8%, transparent);
    }
    .rd-bookmark-main {
        flex: 1;
        background: transparent;
        border: 0;
        cursor: pointer;
        text-align: left;
        padding: 8px 10px;
        color: var(--rd-text);
        overflow: hidden;
    }
    .rd-bookmark-main:hover {
        background: color-mix(in srgb, var(--rd-text) 8%, transparent);
    }
    .rd-bookmark-title {
        font-size: 13px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .rd-bookmark-preview {
        font-size: 12px;
        color: var(--rd-text-soft);
        margin-top: 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .rd-bookmark-time {
        font-size: 11px;
        color: var(--rd-text-soft);
        opacity: 0.7;
        margin-top: 2px;
    }
    .rd-mini-btn {
        background: transparent;
        border: 1px solid var(--rd-border);
        color: var(--rd-text-soft);
        padding: 4px 10px;
        border-radius: var(--radius-xs);
        cursor: pointer;
        font-size: 12px;
    }
    .rd-mini-btn:hover {
        background: color-mix(in srgb, var(--rd-text) 8%, transparent);
        color: var(--rd-accent);
    }
    .rd-mini-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
    }
    .rd-mini-btn.active {
        color: var(--rd-accent);
        border-color: var(--rd-accent);
    }
    .rd-bookmark-del {
        border: 0;
        border-left: 1px solid var(--rd-border);
        border-radius: 0;
        padding: 0 14px;
        font-size: 16px;
    }

    /* 开关 */
    .rd-switch {
        position: relative;
        display: inline-block;
        width: 40px;
        height: 22px;
        flex-shrink: 0;
    }
    .rd-switch input {
        display: none;
    }
    .rd-switch-slider {
        position: absolute;
        inset: 0;
        background: var(--rd-border);
        border-radius: var(--radius-lg);
        transition: background 0.15s;
        cursor: pointer;
    }
    .rd-switch-slider::before {
        content: "";
        position: absolute;
        width: 18px;
        height: 18px;
        left: 2px;
        top: 2px;
        background: #fff;
        border-radius: 50%;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
        transition: transform 0.15s;
    }
    .rd-switch input:checked + .rd-switch-slider {
        background: var(--rd-accent);
    }
    .rd-switch input:checked + .rd-switch-slider::before {
        transform: translateX(18px);
    }

    /* ================================================================
     手机
     ================================================================
     阅读器的分页/滚动本身是量 frameEl 的真实尺寸算的（applyBasicLayout），
     所以尺寸自适应不用改一行 JS：frame 一变窄，单列、行宽、每页高度都跟着
     重算。这里只补三件 CSS 解决不了就会出错的事：

     1. 安卓 edge-to-edge / iPhone 刘海：阅读器上面没有页头，章节名就在状态栏
        底下，必须补安全区；
     2. 底部工具栏的 5 个页签：桌面 10px 内边距 + 12px 字，总高约 44px 刚好
        压线，手机上再压一行就点不准了；
     3. 面板最大高度：50vh 在横屏手机上只有 190px，排版面板有七八行设置，
        必须让它自己能滚。
     ================================================================ */

    :global(:root[data-tepub-layout="phone"]) .rd-corner {
        /* 顶部两个角要压在状态栏下面，底部两个角在手机外壳里已经由底部导航
           让开了位置，不需要再加 safe-bottom（加了会双重留白） */
        font-size: 11px;
        padding: 4px 10px;
        max-width: 60%;
    }

    :global(:root[data-tepub-layout="phone"]) .rd-corner-tl,
    :global(:root[data-tepub-layout="phone"]) .rd-corner-tr {
        top: calc(6px + var(--safe-top, 0px));
    }

    :global(:root[data-tepub-layout="phone"]) .rd-tabs button {
        min-height: 52px;
        padding: 6px 0;
        font-size: 11px;
    }

    /* 激活下划线原来靠 margin-top:36px 硬顶，行高一变就会飘到文字中间 */
    :global(:root[data-tepub-layout="phone"]) .rd-tabs button.active::after {
        margin-top: 0;
        bottom: 4px;
    }

    :global(:root[data-tepub-layout="phone"]) .rd-tabs button {
        position: relative;
    }

    :global(:root[data-tepub-layout="phone"]) .rd-panel {
        max-height: 52vh;
        overflow: auto;
        overscroll-behavior: contain;
        -webkit-overflow-scrolling: touch;
    }

    /* 设置行里的 ± 按钮：桌面 28px 左右，手指按不准相邻的那个 */
    :global(:root[data-tepub-layout="phone"]) .rd-panel button,
    :global(:root[data-tepub-layout="phone"]) .rd-segctrl button {
        min-height: 40px;
        min-width: 40px;
    }

    :global(:root[data-tepub-layout="phone"]) .rd-set-label {
        min-width: 44px;
    }

    /* 目录/书签行：手机上要整行点得中，不能被两行小字挤成 30px。
       .toc-row 由 ReaderTocNode.svelte 渲染，带的是那个组件的作用域属性，
       所以整条包进 :global() 并锚在 .rd-toc-list 上。 */
    :global(:root[data-tepub-layout="phone"] .rd-toc-list .toc-row),
    :global(:root[data-tepub-layout="phone"]) .rd-bookmark-main {
        min-height: 44px;
    }

    /* 脚注弹层：手机上一屏就那么高，24px 边距 + 88vh 会把关闭按钮顶出屏幕 */
</style>
