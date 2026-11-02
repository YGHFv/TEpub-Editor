<script lang="ts">
    import { viewUrl } from "$lib/keepAlive/viewState";

    // 保活视图里页面常驻，全局 page.url 会随别的标签跳转而变
    const ownUrl = viewUrl();
    import { onDestroy } from "svelte";
    import CustomSelect from "$lib/CustomSelect.svelte";
    import {
        processWebEpubFont,
        type WebEpubFontAction,
        type WebEpubFontProcessResult,
    } from "$lib/webEpubFontProcess";
    import { triggerBrowserDownload } from "$lib/webFileWorkflow";
    import { t } from "$lib/i18n.svelte";

    let epubInput: HTMLInputElement | null = null;
    let txtInput: HTMLInputElement | null = null;
    let epubFile: File | null = null;
    let plainTxtFile: File | null = null;
    let txtEncoding = "utf-8";
    let busy = false;
    let dragActive = false;
    let progress = "";
    let errorText = "";
    let result: (WebEpubFontProcessResult & { url: string }) | null = null;

    const rawAction = ownUrl.searchParams.get("tool");
    $: action = (
        rawAction === "font-decrypt" || rawAction === "font-subset"
            ? rawAction
            : "font-encrypt"
    ) as WebEpubFontAction;
    $: decryptMode = action === "font-decrypt";
    $: subsetMode = action === "font-subset";
    $: title = decryptMode
        ? t("EPUB 字体解密")
        : subsetMode
          ? t("EPUB 字体精简")
          : t("EPUB 字体加密");
    $: description = decryptMode
        ? t(
              "恢复 EPUB 中经过字体映射混淆的正文；旧式私用区加密可自动识别，新式正文字形置换需使用同版本明文 TXT 对齐。",
          )
        : subsetMode
          ? t(
                "扫描整本 EPUB 正文实际使用的 Unicode 码点，裁剪未使用字形以减小内嵌字体体积。",
            )
          : t(
                "按段落实际使用的正文字体分别随机打乱汉字映射；标点、标题和字体不支持的文字保持原样，加密前自动精简全部内嵌字体。",
            );

    function clearResult() {
        if (result) URL.revokeObjectURL(result.url);
        result = null;
    }

    async function readPlainText() {
        if (!plainTxtFile) return undefined;
        const bytes = await plainTxtFile.arrayBuffer();
        if (txtEncoding === "auto") {
            try {
                return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            } catch {
                return new TextDecoder("gb18030").decode(bytes);
            }
        }
        return new TextDecoder(txtEncoding).decode(bytes);
    }

    async function run(file = epubFile) {
        if (!file) return;
        epubFile = file;
        clearResult();
        busy = true;
        errorText = "";
        progress = decryptMode
            ? t("正在分析字体映射并恢复正文…")
            : subsetMode
              ? t("正在收集正文码点并裁剪字体…")
              : t("正在分析正文与内嵌字体…");
        try {
            const processed = await processWebEpubFont(
                file,
                action,
                await readPlainText(),
            );
            result = { ...processed, url: URL.createObjectURL(processed.blob) };
            progress = t(processed.message);
        } catch (error) {
            errorText = error instanceof Error ? error.message : String(error);
            progress = t("处理未完成");
        } finally {
            busy = false;
            if (epubInput) epubInput.value = "";
        }
    }

    function handleEpubChange(event: Event) {
        const file =
            (event.currentTarget as HTMLInputElement).files?.[0] || null;
        if (file) void run(file);
    }

    function handleTxtChange(event: Event) {
        plainTxtFile =
            (event.currentTarget as HTMLInputElement).files?.[0] || null;
        errorText = "";
        if (epubFile && plainTxtFile) void run();
    }

    function handleDrop(event: DragEvent) {
        event.preventDefault();
        dragActive = false;
        if (busy) return;
        const files = Array.from(event.dataTransfer?.files || []);
        const epub = files.find((file) =>
            file.name.toLowerCase().endsWith(".epub"),
        );
        const txt = files.find((file) =>
            file.name.toLowerCase().endsWith(".txt"),
        );
        if (txt) plainTxtFile = txt;
        if (epub) void run(epub);
        else errorText = t("请拖入 EPUB 文件。");
    }

    function download() {
        if (!result) return;
        triggerBrowserDownload(result.url, result.outputName);
    }

    onDestroy(clearResult);
</script>

<svelte:head>
    <title>Web {title} - TEpub Editor</title>
    <meta name="description" content={description} />
</svelte:head>

<div class="font-page">
    <input
        bind:this={epubInput}
        class="file-input"
        type="file"
        accept=".epub,application/epub+zip"
        on:change={handleEpubChange}
    />
    <input
        bind:this={txtInput}
        class="file-input"
        type="file"
        accept=".txt,text/plain"
        on:change={handleTxtChange}
    />

    <main class="content">
        <section class="intro-card">
            <span class="font-mark"
                >FONT{decryptMode ? "−" : subsetMode ? "S" : "+"}</span
            >
            <div>
                <span class="kicker">BROWSER LOCAL FONT TOOL</span>
                <h2>{title}</h2>
                <p>{description}</p>
            </div>
            <div class="privacy">
                <strong>本地处理</strong><span>EPUB 与字体不会上传</span>
            </div>
        </section>

        {#if decryptMode}
            <section class="txt-assist">
                <div>
                    <strong>明文 TXT 辅助对齐</strong><span
                        >新式正文字形随机置换需要同版本
                        TXT；旧式私用区文件仍会优先尝试自动恢复</span
                    >
                </div>
                <div class="txt-controls">
                    <CustomSelect
                        value={txtEncoding}
                        options={[
                            { value: "auto", label: "自动识别" },
                            { value: "utf-8", label: "UTF-8" },
                            { value: "gb18030", label: "GB18030" },
                            { value: "big5", label: "Big5" },
                        ]}
                        ariaLabel="TXT 编码"
                        on:change={(event) => (txtEncoding = event.detail)}
                    />
                    <button
                        type="button"
                        disabled={busy}
                        on:click={() => txtInput?.click()}
                        >{plainTxtFile ? plainTxtFile.name : "选择 TXT"}</button
                    >
                    {#if plainTxtFile}<button
                            class="clear"
                            type="button"
                            disabled={busy}
                            title="移除 TXT"
                            on:click={() => {
                                plainTxtFile = null;
                            }}>×</button
                        >{/if}
                </div>
            </section>
        {/if}

        {#if !epubFile && !busy}
            <button
                class="drop-zone"
                class:drag-active={dragActive}
                type="button"
                on:click={() => epubInput?.click()}
                on:dragenter={(event) => {
                    event.preventDefault();
                    dragActive = true;
                }}
                on:dragover={(event) => event.preventDefault()}
                on:dragleave={() => {
                    dragActive = false;
                }}
                on:drop={handleDrop}
            >
                <span class="drop-icon">Aa</span><strong
                    >选择或拖入 EPUB 文件</strong
                ><span
                    >{decryptMode
                        ? "也可以同时拖入对应的明文 TXT"
                        : subsetMode
                          ? "自动保留正文所需字形和基础 ASCII 字符"
                          : "支持 TTF、OTF、WOFF 与 WOFF2 内嵌字体"}</span
                ><span class="choose">选择文件</span>
            </button>
            <section class="notes" aria-label="功能说明">
                <article>
                    <b>01</b>
                    <div>
                        <strong
                            >{decryptMode
                                ? "兼容两种方案"
                                : subsetMode
                                  ? "整书扫描"
                                  : "仅处理正文"}</strong
                        >
                        <p>
                            {decryptMode
                                ? "旧式私用区文件先尝试自动恢复；新式置换文件根据标记只恢复正文段落。"
                                : subsetMode
                                  ? "从 HTML/XHTML 正文收集码点，并额外保留基础 ASCII 字符。"
                                  : "仅随机替换正文段落中的汉字；标题、标点、脚本、样式和无对应字形的文本保持原样。"}
                        </p>
                    </div>
                </article>
                <article>
                    <b>02</b>
                    <div>
                        <strong
                            >{decryptMode
                                ? "TXT 对齐恢复"
                                : subsetMode
                                  ? "仅在变小时写回"
                                  : "各字体独立置换"}</strong
                        >
                        <p>
                            {decryptMode
                                ? "新式随机置换不保存明文映射，需以同版本 TXT 生成恢复表。"
                                : subsetMode
                                  ? "裁剪结果不比原字体小时保持原文件，避免无意义增大 EPUB。"
                                  : "每套正文字体只随机置换自己实际使用且拥有字形的汉字；缺失字形直接跳过，字体之间不共用映射表。"}
                        </p>
                    </div>
                </article>
                <article>
                    <b>03</b>
                    <div>
                        <strong>格式兼容</strong>
                        <p>
                            支持 TTF、OTF、WOFF、WOFF2；OTF 修改后会转换为 TTF
                            并同步更新 EPUB 引用。
                        </p>
                    </div>
                </article>
            </section>
        {:else}
            <section
                class="status-card"
                class:error={Boolean(errorText)}
                class:success={Boolean(result)}
                aria-live="polite"
            >
                {#if busy}<span class="spinner"></span>{:else if result}<span
                        class="state">✓</span
                    >{:else}<span class="state">×</span>{/if}
                <div class="status-copy">
                    <span class="kicker">PROCESS STATUS</span>
                    <h3>{epubFile?.name || "EPUB"}</h3>
                    <p>{errorText || progress}</p>
                    {#if result}<small
                            >{result.mappedCharacters} 个{subsetMode
                                ? "保留码点"
                                : "字符映射"} · {result.changedFonts} 个字体 · {result.changedFiles}
                            个正文 · {result.mode}</small
                        >{/if}
                </div>
                {#if result}<button
                        class="download"
                        type="button"
                        on:click={download}>下载结果</button
                    >{/if}
            </section>
            {#if errorText && decryptMode && !plainTxtFile}
                <button
                    class="txt-callout"
                    type="button"
                    on:click={() => txtInput?.click()}
                    ><strong>使用明文 TXT 重试</strong><span
                        >请选择与该 EPUB 内容、章节顺序一致的 TXT 文件</span
                    ></button
                >
            {/if}
        {/if}
    </main>
</div>

<style>
    :global(body) {
        margin: 0;
        background: var(--color-canvas);
        color: var(--color-text);
        font-family: Inter, "Microsoft YaHei", sans-serif;
    }
    button {
        font: inherit;
    }
    button {
        color: inherit;
    }
    .font-page {
        min-height: 100dvh;
        display: flow-root;
    }
    .kicker {
        color: var(--color-muted);
        font-size: 9px;
        font-weight: 800;
        letter-spacing: 0.15em;
    }
    button:disabled {
        cursor: wait;
        opacity: 0.6;
    }
    .file-input {
        position: fixed;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
    }
    .content {
        width: min(960px, calc(100% - 36px));
        margin: 26px auto;
        display: grid;
        gap: 14px;
    }
    .intro-card {
        display: grid;
        grid-template-columns: 72px minmax(0, 1fr) auto;
        align-items: center;
        gap: 18px;
        padding: 22px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
    }
    .font-mark {
        width: 66px;
        height: 66px;
        display: grid;
        place-items: center;
        border-radius: var(--radius-md);
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
        box-shadow: inset 0 0 0 1px var(--color-border);
        font-size: 12px;
        font-weight: 900;
    }
    .intro-card h2 {
        margin: 4px 0 7px;
        font-size: 22px;
    }
    .intro-card p {
        margin: 0;
        color: var(--color-text-soft);
        font-size: 13px;
        line-height: 1.55;
    }
    .privacy {
        display: grid;
        gap: 4px;
        padding-left: 20px;
        border-left: 1px solid var(--color-border);
    }
    .privacy strong {
        color: var(--color-success);
        font-size: 11px;
    }
    .privacy span {
        color: var(--color-muted);
        font-size: 9px;
    }
    .txt-assist {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 18px;
        padding: 15px 18px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }
    .txt-assist > div:first-child {
        display: grid;
        gap: 4px;
    }
    .txt-assist strong {
        font-size: 12px;
    }
    .txt-assist span {
        color: var(--color-muted);
        font-size: 10px;
    }
    .txt-controls {
        display: flex;
        gap: 6px;
        min-width: 0;
    }
    .txt-controls :global(.custom-select) {
        width: 132px;
        flex: 0 0 132px;
    }
    .txt-controls :global(.custom-select-trigger),
    .txt-controls button {
        min-height: var(--control-height);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        font-size: 10px;
    }
    .txt-controls button {
        padding: 0 10px;
    }
    .txt-controls button {
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        cursor: pointer;
    }
    .txt-controls .clear {
        width: 34px;
        padding: 0;
        color: var(--color-danger);
    }
    .drop-zone {
        min-height: 285px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        border: 1px dashed var(--color-border-strong);
        border-radius: var(--radius-md);
        background: var(--color-surface);
        cursor: pointer;
        transition: 0.18s ease;
    }
    .drop-zone:hover,
    .drop-zone.drag-active {
        border-color: var(--color-accent);
        background: var(--color-surface-soft);
    }
    .drop-icon {
        width: 52px;
        height: 52px;
        display: grid;
        place-items: center;
        border-radius: var(--radius-md);
        background: var(--color-accent-soft);
        color: var(--color-accent);
        font-family: Georgia, serif;
        font-size: 20px;
        font-weight: 700;
    }
    .drop-zone strong {
        font-size: 18px;
    }
    .drop-zone > span:not(.drop-icon):not(.choose) {
        color: var(--color-muted);
        font-size: 11px;
    }
    .choose {
        margin-top: 8px;
        padding: 8px 17px;
        border-radius: var(--radius-xs);
        background: var(--color-accent);
        color: var(--color-accent-contrast);
        font-size: 11px;
        font-weight: 800;
    }
    .status-card {
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr) auto;
        align-items: center;
        gap: 14px;
        min-height: 130px;
        padding: 20px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
    }
    .status-card.success {
        border-color: color-mix(in srgb, var(--color-success) 30%, transparent);
        background: var(--color-surface);
    }
    .status-card.error {
        border-color: color-mix(in srgb, var(--color-danger) 30%, transparent);
        background: var(--color-danger-soft);
    }
    .state {
        width: 40px;
        height: 40px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        background: var(--color-success-soft);
        color: var(--color-success);
        font-size: 18px;
        font-weight: 900;
    }
    .error .state {
        background: var(--color-danger-soft);
        color: var(--color-danger);
    }
    .status-copy {
        min-width: 0;
    }
    .status-copy h3 {
        margin: 4px 0;
        font-size: 15px;
        overflow-wrap: anywhere;
    }
    .status-copy p {
        margin: 0;
        color: var(--color-text-soft);
        font-size: 11px;
        line-height: 1.5;
    }
    .status-copy small {
        display: block;
        margin-top: 6px;
        color: var(--color-muted);
        font-size: 9px;
    }
    .download {
        min-height: 36px;
        padding: 0 15px;
        border: 1px solid var(--color-accent);
        border-radius: var(--radius-xs);
        background: var(--color-accent);
        color: var(--color-accent-contrast);
        font-size: 11px;
        font-weight: 800;
        cursor: pointer;
    }
    .spinner {
        width: 30px;
        height: 30px;
        border: 3px solid var(--color-border);
        border-top-color: var(--color-accent-deep);
        border-radius: 50%;
        animation: spin 0.75s linear infinite;
    }
    @keyframes spin {
        to {
            transform: rotate(360deg);
        }
    }
    .txt-callout {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 14px 17px;
        border: 1px solid
            color-mix(in srgb, var(--color-warning) 35%, transparent);
        border-radius: var(--radius-sm);
        background: var(--color-warning-soft);
        color: var(--color-warning-deep);
        cursor: pointer;
    }
    .txt-callout strong {
        font-size: 11px;
    }
    .txt-callout span {
        font-size: 9px;
    }
    .notes {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 12px;
    }
    .notes article {
        min-width: 0;
        display: grid;
        grid-template-columns: 36px minmax(0, 1fr);
        gap: 2px 10px;
        padding: 14px 18px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }
    .notes b {
        grid-row: 1 / 3;
        color: var(--color-accent-deep);
        font-size: 11px;
    }
    .notes strong {
        font-size: 13px;
    }
    .notes p {
        margin: 0;
        color: var(--color-muted);
        font-size: 11px;
        line-height: 1.45;
    }
    @media (max-width: 700px) {
        .content {
            width: calc(100% - 24px);
            margin: 14px auto 28px;
        }
        .intro-card {
            grid-template-columns: 52px minmax(0, 1fr);
            padding: 16px;
            gap: 12px;
        }
        .font-mark {
            width: 50px;
            height: 50px;
        }
        .intro-card h2 {
            font-size: 18px;
        }
        .privacy {
            grid-column: 1 / -1;
            padding: 10px 0 0;
            border-left: 0;
            border-top: 1px solid var(--color-border);
        }
        .txt-assist {
            align-items: flex-start;
            flex-direction: column;
        }
        .txt-controls {
            width: 100%;
            flex-wrap: wrap;
        }
        .txt-controls button:not(.clear) {
            flex: 1;
        }
        .drop-zone {
            min-height: 250px;
            padding: 18px;
        }
        .drop-zone > span:not(.drop-icon):not(.choose) {
            text-align: center;
            line-height: 1.5;
        }
        .status-card {
            grid-template-columns: 40px minmax(0, 1fr);
        }
        .download {
            grid-column: 2;
            justify-self: start;
        }
        .txt-callout {
            align-items: flex-start;
            flex-direction: column;
        }
        .notes {
            grid-template-columns: 1fr;
        }
    }
</style>
