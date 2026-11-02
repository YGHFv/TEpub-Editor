<script lang="ts">
    import { viewUrl } from "$lib/keepAlive/viewState";

    // 保活视图里页面常驻，全局 page.url 会随别的标签跳转而变
    const ownUrl = viewUrl();
    import { onDestroy } from "svelte";
    import { localizeUiData, t } from "$lib/i18n.svelte";
    import {
        processWebEpub,
        type WebEpubProcessAction,
        type WebEpubProcessResult,
        type WebImageFormat,
    } from "$lib/webEpubProcess";
    import { triggerBrowserDownload } from "$lib/webFileWorkflow";

    type ToolConfig = {
        title: string;
        kicker: string;
        description: string;
        detail: string;
        output: string;
        features: Array<{ title: string; detail: string }>;
    };

    type ProcessedItem = WebEpubProcessResult & { url: string };
    type FailedItem = { sourceName: string; error: string };

    const CONFIGS: Record<WebEpubProcessAction, ToolConfig> = {
        "file-encrypt": {
            title: "EPUB 文件加密",
            kicker: "FILE OBFUSCATION",
            description:
                "混淆 EPUB manifest 资源文件名，并同步改写 OPF、HTML 与 CSS 引用。",
            detail: "此功能用于降低 EPUB 内部资源的直接可读性，不属于密码学加密。",
            output: "_encrypt.epub",
            features: [
                {
                    title: "资源改名",
                    detail: "依据 manifest 为包内资源生成混淆名称，降低直接辨识度",
                },
                {
                    title: "引用同步",
                    detail: "同步改写 OPF、HTML 与 CSS 引用，保持阅读结构有效",
                },
                {
                    title: "本地批量",
                    detail: "支持一次处理多本 EPUB，文件始终留在当前设备",
                },
            ],
        },
        "file-decrypt": {
            title: "EPUB 文件解密",
            kicker: "FILE RESTORE",
            description:
                "依据 OPF manifest ID 恢复混淆文件名，并修复内部资源引用。",
            detail: "同时清理 Windows 不兼容字符，便于后续编辑和解压。",
            output: "_decrypt.epub",
            features: [
                {
                    title: "名称恢复",
                    detail: "依据 manifest 标识恢复清晰、便于编辑的资源文件名",
                },
                {
                    title: "引用修复",
                    detail: "同步修复正文、样式与包文档中的相对资源引用",
                },
                {
                    title: "路径清理",
                    detail: "移除 Windows 不兼容字符，改善解压和编辑兼容性",
                },
            ],
        },
        "epub-reformat": {
            title: "EPUB 结构重构",
            kicker: "PACKAGE REFORMAT",
            description:
                "将 EPUB 整理为标准 OEBPS 目录结构，并补登记未写入 manifest 的资源。",
            detail: "文本、样式、图片、字体、音视频会归入对应目录，所有引用同步更新。",
            output: "_reformat.epub",
            features: [
                {
                    title: "标准目录",
                    detail: "文本、样式、图片、字体与媒体资源归入标准 OEBPS 子目录",
                },
                {
                    title: "补全清单",
                    detail: "扫描未登记资源并补写 OPF manifest 与正确媒体类型",
                },
                {
                    title: "同步引用",
                    detail: "统一更新 HTML、CSS、OPF、NCX 与导航中的相对路径",
                },
            ],
        },
        "image-convert": {
            title: "图片格式转换",
            kicker: "IMAGE CONVERTER",
            description:
                "在 EPUB 内进行 WebP 与 PNG/JPEG 双向转换，并同步更新资源路径与媒体类型。",
            detail: "自动模式把 WebP 按透明通道转为 PNG/JPEG；选择 WebP 时转换 PNG/JPEG。",
            output: "_transfer.epub",
            features: [
                {
                    title: "格式识别",
                    detail: "自动扫描 EPUB 内可转换的 WebP、PNG 与 JPEG 图片",
                },
                {
                    title: "透明保护",
                    detail: "自动模式依据透明通道选择 PNG 或 JPEG，避免背景丢失",
                },
                {
                    title: "清单同步",
                    detail: "同时更新资源扩展名、媒体类型和正文样式中的引用",
                },
            ],
        },
    };

    const ACTIONS = new Set<WebEpubProcessAction>([
        "file-encrypt",
        "file-decrypt",
        "epub-reformat",
        "image-convert",
    ]);

    let fileInput: HTMLInputElement | null = null;
    let busy = false;
    let dragActive = false;
    let progress = "";
    let results: ProcessedItem[] = [];
    let failures: FailedItem[] = [];
    let imageFormat: WebImageFormat = "auto";

    const rawAction = ownUrl.searchParams.get(
        "tool",
    ) as WebEpubProcessAction | null;
    $: action =
        rawAction && ACTIONS.has(rawAction) ? rawAction : "epub-reformat";
    $: config = localizeUiData(CONFIGS[action]);

    function clearResults() {
        for (const result of results) URL.revokeObjectURL(result.url);
        results = [];
        failures = [];
    }

    async function processFiles(files: File[]) {
        const epubFiles = files.filter((file) =>
            file.name.toLowerCase().endsWith(".epub"),
        );
        if (!epubFiles.length) {
            failures = [
                {
                    sourceName: t("未选择文件"),
                    error: t("请选择扩展名为 .epub 的文件。"),
                },
            ];
            return;
        }
        clearResults();
        busy = true;
        const completed: ProcessedItem[] = [];
        const failed: FailedItem[] = [];
        try {
            for (let index = 0; index < epubFiles.length; index += 1) {
                const file = epubFiles[index];
                progress = t("正在处理 {current} / {total}：{name}", {
                    current: index + 1,
                    total: epubFiles.length,
                    name: file.name,
                });
                try {
                    const result = await processWebEpub(file, action, {
                        imageFormat,
                    });
                    completed.push({
                        ...result,
                        url: URL.createObjectURL(result.blob),
                    });
                    results = [...completed];
                } catch (error) {
                    failed.push({
                        sourceName: file.name,
                        error:
                            error instanceof Error
                                ? error.message
                                : String(error),
                    });
                    failures = [...failed];
                }
            }
            progress = t("处理完成：{success} 成功 / {failed} 失败", {
                success: completed.length,
                failed: failed.length,
            });
        } finally {
            busy = false;
            if (fileInput) fileInput.value = "";
        }
    }

    function handleFileChange(event: Event) {
        const files = Array.from(
            (event.currentTarget as HTMLInputElement).files || [],
        );
        // 空 change 不是"选错了文件"，是"这次没选"（取消对话框、或同一次
        // 选择被清空后补发的事件）。以前这里会往结果里塞一条红字失败，
        // 明明上一批文件已经处理成功，屏幕上却挂着「未选择文件」。
        if (!files.length) return;
        void processFiles(files);
    }

    function handleDrop(event: DragEvent) {
        event.preventDefault();
        dragActive = false;
        if (!busy)
            void processFiles(Array.from(event.dataTransfer?.files || []));
    }

    function downloadResult(result: ProcessedItem) {
        triggerBrowserDownload(result.url, result.outputName);
    }

    async function downloadAll() {
        for (const result of results) {
            downloadResult(result);
            await new Promise((resolve) => setTimeout(resolve, 180));
        }
    }

    onDestroy(clearResults);
</script>

<svelte:head>
    <title>Web {config.title} - TEpub Editor</title>
    <meta name="description" content={config.description} />
</svelte:head>

<div class="process-page">
    <input
        bind:this={fileInput}
        class="file-input"
        type="file"
        accept=".epub,application/epub+zip"
        multiple
        on:change={handleFileChange}
    />

    <main class="content">
        <section class="intro-card">
            <div class="tool-mark">
                {action === "image-convert"
                    ? "IMG"
                    : action === "epub-reformat"
                      ? "REF"
                      : action === "file-encrypt"
                        ? "LOCK"
                        : "OPEN"}
            </div>
            <div>
                <span class="kicker">{config.kicker}</span>
                <h2>{config.title}</h2>
                <p>{config.description}</p>
                <small>{config.detail}</small>
            </div>
            <div class="output-note">
                <span>输出文件</span><strong>*{config.output}</strong>
            </div>
        </section>

        {#if action === "image-convert"}
            <section class="format-panel">
                <div>
                    <strong>输出格式</strong><span
                        >自动/PNG/JPEG 处理 WebP；WebP 处理 PNG/JPEG</span
                    >
                </div>
                <div class="segments" aria-label="图片输出格式">
                    <button
                        class:active={imageFormat === "auto"}
                        type="button"
                        disabled={busy}
                        on:click={() => {
                            imageFormat = "auto";
                        }}>自动</button
                    >
                    <button
                        class:active={imageFormat === "png"}
                        type="button"
                        disabled={busy}
                        on:click={() => {
                            imageFormat = "png";
                        }}>PNG</button
                    >
                    <button
                        class:active={imageFormat === "jpeg"}
                        type="button"
                        disabled={busy}
                        on:click={() => {
                            imageFormat = "jpeg";
                        }}>JPEG</button
                    >
                    <button
                        class:active={imageFormat === "webp"}
                        type="button"
                        disabled={busy}
                        on:click={() => {
                            imageFormat = "webp";
                        }}>WebP</button
                    >
                </div>
            </section>
        {/if}

        {#if !results.length && !failures.length}
            <button
                class="drop-zone"
                class:drag-active={dragActive}
                type="button"
                disabled={busy}
                on:click={() => fileInput?.click()}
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
                {#if busy}<span class="spinner"></span><strong
                        >正在处理 EPUB</strong
                    ><span>{t(progress)}</span>
                {:else}<span class="upload-icon">+</span><strong
                        >选择或拖入 EPUB 文件</strong
                    ><span>支持一次处理多个文件 · 文件不会上传服务器</span><span
                        class="choose">选择文件</span
                    >{/if}
            </button>
            {#if !busy}
                <section class="features" aria-label="功能说明">
                    {#each config.features as feature, index}
                        <article>
                            <b>{String(index + 1).padStart(2, "0")}</b>
                            <strong>{feature.title}</strong>
                            <span>{feature.detail}</span>
                        </article>
                    {/each}
                </section>
            {/if}
        {:else}
            <section class="results-panel" aria-live="polite">
                <div class="results-head">
                    <div>
                        <span class="kicker">PROCESS RESULTS</span>
                        <h3>{t(progress)}</h3>
                    </div>
                    <button
                        class="secondary"
                        type="button"
                        disabled={busy}
                        on:click={() => fileInput?.click()}>添加新文件</button
                    >
                </div>
                <div class="result-list">
                    {#each results as result}
                        <article class:unchanged={!result.changed}>
                            <span class="state"
                                >{result.changed ? "✓" : "–"}</span
                            >
                            <div class="result-copy">
                                <strong>{result.sourceName}</strong>
                                <p>{t(result.message)}</p>
                                <small
                                    >{t("{count} 个相关条目", {
                                        count: result.processedEntries,
                                    })} · {result.outputName}</small
                                >
                            </div>
                            <button
                                type="button"
                                on:click={() => downloadResult(result)}
                                >{result.changed
                                    ? "下载结果"
                                    : "下载原文件"}</button
                            >
                        </article>
                    {/each}
                    {#each failures as failure}
                        <article class="failed">
                            <span class="state">×</span>
                            <div class="result-copy">
                                <strong>{failure.sourceName}</strong>
                                <p>{t(failure.error)}</p>
                            </div>
                        </article>
                    {/each}
                    {#if busy}<article class="pending">
                            <span class="spinner small"></span>
                            <div class="result-copy">
                                <strong>处理中</strong>
                                <p>{t(progress)}</p>
                            </div>
                        </article>{/if}
                </div>
            </section>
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
    .process-page {
        min-height: 100dvh;
        display: flow-root;
    }
    .kicker {
        color: var(--color-muted);
        font-size: 9px;
        font-weight: 800;
        letter-spacing: 0.15em;
    }
    .secondary {
        min-height: 36px;
        padding: 0 16px;
        border-radius: var(--radius-sm);
        font-size: 12px;
        font-weight: 800;
        cursor: pointer;
    }
    .secondary {
        border: 1px solid var(--color-border);
        background: var(--color-surface);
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
        width: min(1040px, calc(100% - 36px));
        margin: 26px auto;
        display: grid;
        gap: 14px;
    }
    .intro-card {
        min-width: 0;
        box-sizing: border-box;
        display: grid;
        grid-template-columns: 70px minmax(0, 1fr) auto;
        align-items: center;
        gap: 18px;
        padding: 22px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
        box-shadow: none;
    }
    .intro-card > div:nth-child(2) {
        min-width: 0;
    }
    .tool-mark {
        width: 64px;
        height: 64px;
        display: grid;
        place-items: center;
        border-radius: var(--radius-md);
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
        box-shadow: inset 0 0 0 1px var(--color-border);
        font-size: 12px;
        font-weight: 900;
        letter-spacing: 0.08em;
    }
    .intro-card h2 {
        margin: 4px 0 7px;
        font-size: 22px;
    }
    .intro-card p {
        margin: 0;
        overflow-wrap: anywhere;
        color: var(--color-text-soft);
        font-size: 13px;
        line-height: 1.55;
    }
    .intro-card small {
        display: block;
        margin-top: 5px;
        overflow-wrap: anywhere;
        color: var(--color-muted);
        font-size: 11px;
    }
    .output-note {
        min-width: 132px;
        display: grid;
        gap: 5px;
        padding-left: 20px;
        border-left: 1px solid var(--color-border);
    }
    .output-note span {
        color: var(--color-muted);
        font-size: 10px;
    }
    .output-note strong {
        color: var(--color-text-soft);
        font-family: ui-monospace, Consolas, monospace;
        font-size: 11px;
    }
    .format-panel {
        min-width: 0;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 20px;
        padding: 15px 18px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }
    .format-panel > div:first-child {
        display: grid;
        gap: 3px;
    }
    .format-panel strong {
        font-size: 12px;
    }
    .format-panel span {
        color: var(--color-muted);
        font-size: 10px;
    }
    .segments {
        display: flex;
        gap: 3px;
        padding: 3px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface-soft);
    }
    .segments button {
        min-width: 66px;
        padding: 6px 10px;
        border: 0;
        border-radius: var(--radius-xs);
        background: transparent;
        color: var(--color-muted);
        font-size: 11px;
        cursor: pointer;
    }
    .segments button.active {
        background: var(--color-surface);
        color: var(--color-accent);
        box-shadow: var(--shadow-xs);
        font-weight: 800;
    }
    .drop-zone {
        min-width: 0;
        box-sizing: border-box;
        min-height: 290px;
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
    .drop-zone strong {
        font-size: 18px;
    }
    .drop-zone > span:not(.upload-icon):not(.choose):not(.spinner) {
        color: var(--color-muted);
        font-size: 12px;
    }
    .features {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 12px;
    }
    .features article {
        min-width: 0;
        display: grid;
        grid-template-columns: 36px minmax(0, 1fr);
        gap: 2px 10px;
        padding: 14px 18px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }
    .features b {
        grid-row: 1 / 3;
        color: var(--color-accent);
        font-size: 11px;
    }
    .features strong {
        font-size: 13px;
    }
    .features span {
        color: var(--color-muted);
        font-size: 11px;
        line-height: 1.45;
    }
    .upload-icon {
        width: 48px;
        height: 48px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        background: var(--color-accent-soft);
        color: var(--color-accent);
        font-size: 28px;
        font-weight: 300;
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
    .spinner {
        width: 28px;
        height: 28px;
        border: 3px solid var(--color-border);
        border-top-color: var(--color-accent);
        border-radius: 50%;
        animation: spin 0.75s linear infinite;
    }
    .spinner.small {
        width: 18px;
        height: 18px;
        border-width: 2px;
    }
    @keyframes spin {
        to {
            transform: rotate(360deg);
        }
    }
    .results-panel {
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
        overflow: hidden;
    }
    .results-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        padding: 16px 18px;
        border-bottom: 1px solid var(--color-border);
    }
    .results-head h3 {
        margin: 4px 0 0;
        font-size: 14px;
    }
    .result-list {
        display: grid;
        gap: 8px;
        padding: 12px;
    }
    .result-list article {
        display: grid;
        grid-template-columns: 34px minmax(0, 1fr) auto;
        align-items: center;
        gap: 11px;
        padding: 13px;
        border: 1px solid
            color-mix(in srgb, var(--color-success) 30%, transparent);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }
    .result-list article.unchanged {
        border-color: var(--color-border);
        background: var(--color-surface-soft);
    }
    .result-list article.failed {
        border-color: color-mix(in srgb, var(--color-danger) 30%, transparent);
        background: var(--color-danger-soft);
    }
    .result-list article.pending {
        border-color: var(--color-border);
        background: var(--color-surface-soft);
    }
    .state {
        width: 30px;
        height: 30px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        background: var(--color-success-soft);
        color: var(--color-success);
        font-weight: 900;
    }
    .failed .state {
        background: var(--color-danger-soft);
        color: var(--color-danger);
    }
    .unchanged .state {
        background: var(--color-canvas);
        color: var(--color-muted);
    }
    .result-copy {
        min-width: 0;
        display: grid;
        gap: 3px;
    }
    .result-copy strong {
        overflow-wrap: anywhere;
        font-size: 12px;
    }
    .result-copy p {
        margin: 0;
        color: var(--color-text-soft);
        font-size: 11px;
        line-height: 1.45;
    }
    .result-copy small {
        color: var(--color-muted);
        font-size: 9px;
        overflow-wrap: anywhere;
    }
    .result-list article > button {
        min-height: 32px;
        padding: 0 12px;
        border: 1px solid var(--color-border-strong);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        color: var(--color-accent);
        font-size: 10px;
        font-weight: 800;
        cursor: pointer;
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
        .tool-mark {
            width: 50px;
            height: 50px;
            border-radius: var(--radius-md);
        }
        .intro-card h2 {
            font-size: 18px;
        }
        .output-note {
            grid-column: 1 / -1;
            padding: 10px 0 0;
            border-left: 0;
            border-top: 1px solid var(--color-border);
        }
        .format-panel {
            align-items: flex-start;
            flex-direction: column;
        }
        .segments {
            width: 100%;
            box-sizing: border-box;
        }
        .segments button {
            flex: 1;
        }
        .drop-zone {
            min-height: 250px;
            padding: 18px;
        }
        .drop-zone > span:not(.upload-icon):not(.choose):not(.spinner) {
            text-align: center;
            line-height: 1.5;
        }
        .features {
            grid-template-columns: 1fr;
        }
        .result-list article {
            grid-template-columns: 32px minmax(0, 1fr);
        }
        .result-list article > button {
            grid-column: 2;
            justify-self: start;
        }
    }
</style>
