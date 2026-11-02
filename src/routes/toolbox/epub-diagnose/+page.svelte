<script lang="ts">
    import {
        diagnoseWebEpub,
        formatWebEpubDiagnosticReport,
        type WebEpubDiagnosticIssue,
        type WebEpubDiagnosticResult,
    } from "$lib/webEpubDiagnose";
    import ToolImportPage from "$lib/ToolImportPage.svelte";
    import {
        downloadBrowserBlob,
        validateBrowserFiles,
    } from "$lib/webFileWorkflow";
    import { t } from "$lib/i18n.svelte";

    type IssueFilter = "all" | "error" | "warning";

    let fileInput: HTMLInputElement | null = null;
    let results: WebEpubDiagnosticResult[] = [];
    let activeResultIndex = 0;
    let issueFilter: IssueFilter = "all";
    let busy = false;
    let progressText = "";
    let errorText = "";

    $: activeResult = results[activeResultIndex] || null;
    $: visibleIssues = activeResult
        ? activeResult.issues.filter(
              (issue) => issueFilter === "all" || issue.level === issueFilter,
          )
        : [];
    $: totalErrors = results.reduce(
        (sum, result) => sum + result.errorCount,
        0,
    );
    $: totalWarnings = results.reduce(
        (sum, result) => sum + result.warningCount,
        0,
    );

    function formatBytes(bytes: number) {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    }

    async function diagnoseFiles(files: File[]) {
        const validation = validateBrowserFiles(files, {
            extensions: ["epub"],
            mimeTypes: ["application/epub+zip"],
            multiple: true,
        });
        const epubFiles = validation.accepted;
        if (!epubFiles.length) {
            errorText = t("请选择扩展名为 .epub 的文件。");
            return;
        }

        busy = true;
        errorText = "";
        results = [];
        activeResultIndex = 0;
        issueFilter = "all";
        try {
            const nextResults: WebEpubDiagnosticResult[] = [];
            for (let index = 0; index < epubFiles.length; index += 1) {
                progressText = t(
                    "正在诊断 {current} / {total}：{name}",
                    {
                        current: index + 1,
                        total: epubFiles.length,
                        name: epubFiles[index].name,
                    },
                );
                nextResults.push(await diagnoseWebEpub(epubFiles[index]));
                results = [...nextResults];
            }
            progressText = t("已完成 {count} 个 EPUB 文件的诊断。", {
                count: epubFiles.length,
            });
        } catch (error) {
            errorText = t("诊断失败：{error}", { error: String(error) });
        } finally {
            busy = false;
            if (fileInput) fileInput.value = "";
        }
    }

    function handleFileChange(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const files = Array.from(input.files || []);
        // 取消选择时浏览器也会派发 change，files 为空。那不是"选错了文件"，
        // 不该把已有的诊断结果替换成一条红字失败。
        if (!files.length) return;
        void diagnoseFiles(files);
    }

    function handleImportFiles(event: CustomEvent<File[]>) {
        void diagnoseFiles(event.detail);
    }

    function openPicker() {
        if (!busy) fileInput?.click();
    }

    function selectResult(index: number) {
        activeResultIndex = index;
        issueFilter = "all";
    }

    function downloadReport() {
        if (!results.length) return;
        const report = formatWebEpubDiagnosticReport(results);
        downloadBrowserBlob(
            new Blob([report], { type: "text/plain;charset=utf-8" }),
            `tepub-epub-diagnostic-${new Date().toISOString().slice(0, 10)}.txt`,
        );
    }

    function issueLabel(issue: WebEpubDiagnosticIssue) {
        const labels: Record<string, string> = {
            "invalid-zip": t("压缩包无效"),
            "missing-mimetype": t("缺少 mimetype"),
            "missing-container": t("缺少 container.xml"),
            "container-parse": t("container.xml 无法解析"),
            "missing-opf": t("缺少 OPF"),
            "manifest-parse": t("manifest 无法解析"),
            "manifest-missing": t("manifest 资源缺失"),
            "case-mismatch": t("路径大小写不一致"),
            "unregistered-resource": t("资源未登记"),
            "ref-case-mismatch": t("引用大小写不一致"),
            "missing-reference": t("引用目标缺失"),
            "read-entry": t("资源读取失败"),
        };
        return labels[issue.kind] || issue.kind;
    }
</script>

<svelte:head>
    <title>EPUB 结构诊断 - TEpub Editor</title>
    <meta
        name="description"
        content="在浏览器本地检查 EPUB 的 OPF、manifest 与内部资源引用。"
    />
</svelte:head>

<div class="diagnose-page">
    <input
        bind:this={fileInput}
        class="file-input"
        type="file"
        accept=".epub,application/epub+zip"
        multiple
        on:change={handleFileChange}
    />

    {#if !results.length && !busy}
        <ToolImportPage
            mark="CHK"
            kicker="EPUB DIAGNOSTIC"
            title="EPUB 结构诊断"
            description="检查 EPUB 容器、资源清单与内部引用，定位缺失文件、路径大小写和断链问题。"
            privacy="检查过程完全在当前浏览器中完成，文件不会上传服务器。"
            outputLabel="诊断输出"
            outputValue="TXT 报告"
            features={[
                {
                    title: "容器结构",
                    detail: "检查 mimetype、container.xml 与 OPF 路径",
                },
                {
                    title: "资源清单",
                    detail: "检查 manifest 缺失项、未登记资源与路径大小写",
                },
                {
                    title: "内部引用",
                    detail: "扫描 HTML、CSS、SVG、NCX 中的断链引用",
                },
            ]}
            prompt="选择或拖入 EPUB 文件"
            hint="支持一次诊断多个文件"
            actionLabel="选择 EPUB 文件"
            accept=".epub,application/epub+zip"
            multiple
            {busy}
            {errorText}
            on:select={openPicker}
            on:files={handleImportFiles}
        />
    {:else if busy && !results.length}
        <main class="loading-shell" aria-live="polite">
            <span class="spinner"></span>
            <strong>正在解包并检查 EPUB</strong>
            <span>{progressText}</span>
        </main>
    {:else}
        <main class="result-workspace">
            <aside class="file-sidebar">
                <div class="sidebar-summary">
                    <span>{results.length} 个文件</span>
                    <strong>{totalErrors} 错误 · {totalWarnings} 警告</strong>
                </div>
                <div class="file-list">
                    {#each results as result, index}
                        <button
                            class:active={index === activeResultIndex}
                            type="button"
                            on:click={() => selectResult(index)}
                        >
                            <span
                                class="file-state"
                                class:clean={!result.errorCount &&
                                    !result.warningCount}
                                class:error={result.errorCount > 0}
                            >
                                {result.errorCount
                                    ? "×"
                                    : result.warningCount
                                      ? "!"
                                      : "✓"}
                            </span>
                            <span class="file-copy">
                                <strong title={result.sourceName}
                                    >{result.sourceName}</strong
                                >
                                <small
                                    >{result.errorCount} 错误 · {result.warningCount}
                                    警告</small
                                >
                            </span>
                        </button>
                    {/each}
                    {#if busy}
                        <div class="pending-file">
                            <span class="spinner small"></span>{progressText}
                        </div>
                    {/if}
                </div>
            </aside>

            {#if activeResult}
                <section class="report-panel">
                    <div class="workspace-actions">
                        <button
                            class="secondary"
                            type="button"
                            on:click={downloadReport}>下载报告</button
                        >
                        <button
                            class="primary"
                            type="button"
                            disabled={busy}
                            on:click={openPicker}>重新选择</button
                        >
                    </div>
                    <div class="report-head">
                        <div>
                            <span class="eyebrow">DIAGNOSTIC REPORT</span>
                            <h2>{activeResult.sourceName}</h2>
                            <p>
                                {formatBytes(activeResult.sourceSize)} · OPF：{activeResult.opfPath ||
                                    "未发现"}
                            </p>
                        </div>
                        <span
                            class:clean={!activeResult.errorCount &&
                                !activeResult.warningCount}
                            class="result-badge"
                        >
                            {activeResult.errorCount
                                ? "发现错误"
                                : activeResult.warningCount
                                  ? "需要注意"
                                  : "检查通过"}
                        </span>
                    </div>

                    <div class="metrics">
                        <article>
                            <span>ZIP 条目</span><strong
                                >{activeResult.totalEntries}</strong
                            >
                        </article>
                        <article>
                            <span>Manifest</span><strong
                                >{activeResult.manifestItems}</strong
                            >
                        </article>
                        <article class="error-metric">
                            <span>错误</span><strong
                                >{activeResult.errorCount}</strong
                            >
                        </article>
                        <article class="warning-metric">
                            <span>警告</span><strong
                                >{activeResult.warningCount}</strong
                            >
                        </article>
                    </div>

                    <div class="issue-toolbar">
                        <h3>问题列表</h3>
                        <div class="filter-tabs" aria-label="筛选诊断问题">
                            <button
                                class:active={issueFilter === "all"}
                                type="button"
                                on:click={() => {
                                    issueFilter = "all";
                                }}>全部</button
                            >
                            <button
                                class:active={issueFilter === "error"}
                                type="button"
                                on:click={() => {
                                    issueFilter = "error";
                                }}>错误 {activeResult.errorCount}</button
                            >
                            <button
                                class:active={issueFilter === "warning"}
                                type="button"
                                on:click={() => {
                                    issueFilter = "warning";
                                }}>警告 {activeResult.warningCount}</button
                            >
                        </div>
                    </div>

                    <div class="issue-list">
                        {#if !activeResult.issues.length}
                            <div class="clean-state">
                                <span>✓</span><strong>未发现明显结构问题</strong
                                >
                                <p>
                                    EPUB
                                    的容器、资源清单与内部引用均通过当前检查。
                                </p>
                            </div>
                        {:else if !visibleIssues.length}
                            <div class="no-filter-result">
                                当前筛选下没有问题。
                            </div>
                        {:else}
                            {#each visibleIssues as issue}
                                <article
                                    class:error={issue.level === "error"}
                                    class="issue-row"
                                >
                                    <span class="level-icon"
                                        >{issue.level === "error"
                                            ? "×"
                                            : "!"}</span
                                    >
                                    <div>
                                        <div class="issue-title">
                                            <strong>{issueLabel(issue)}</strong
                                            ><code>{issue.kind}</code>
                                        </div>
                                        <p>{issue.message}</p>
                                        {#if issue.path}<span class="issue-path"
                                                >{issue.path}</span
                                            >{/if}
                                    </div>
                                </article>
                            {/each}
                        {/if}
                    </div>
                </section>
            {/if}
        </main>
    {/if}

    {#if errorText && results.length}<div class="floating-error">
            {errorText}
        </div>{/if}
</div>

<style>
    :global(body) {
        margin: 0;
        overflow: hidden;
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
    .diagnose-page {
        min-height: 100vh;
        height: 100vh;
        background: var(--color-canvas);
    }
    .eyebrow {
        color: var(--color-muted);
        font-size: 9px;
        font-weight: 800;
        letter-spacing: 0.16em;
    }
    .primary,
    .secondary {
        min-height: 36px;
        padding: 0 16px;
        border-radius: var(--radius-sm);
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
    }
    .primary {
        border: 1px solid var(--color-accent);
        background: var(--color-accent);
        color: var(--color-accent-contrast);
    }
    .secondary {
        border: 1px solid var(--color-border);
        background: var(--color-surface);
        color: var(--color-text-soft);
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
    .floating-error {
        padding: 10px 14px;
        border: 1px solid
            color-mix(in srgb, var(--color-danger) 28%, transparent);
        border-radius: var(--radius-sm);
        background: var(--color-danger-soft);
        color: var(--color-danger);
        font-size: 13px;
    }
    .loading-shell {
        min-height: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 12px;
        color: var(--color-text-soft);
    }
    .loading-shell strong {
        color: var(--color-text);
        font-size: 18px;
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
        width: 14px;
        height: 14px;
        border-width: 2px;
        flex: 0 0 auto;
    }
    @keyframes spin {
        to {
            transform: rotate(360deg);
        }
    }
    .result-workspace {
        min-height: 0;
        height: 100%;
        display: grid;
        grid-template-columns: 270px minmax(0, 1fr);
        overflow: hidden;
    }
    .file-sidebar {
        min-height: 0;
        display: grid;
        grid-template-rows: auto minmax(0, 1fr);
        border-right: 1px solid var(--color-border);
        background: var(--color-surface-soft);
    }
    .sidebar-summary {
        display: grid;
        gap: 3px;
        padding: 16px;
        border-bottom: 1px solid var(--color-border);
    }
    .sidebar-summary span {
        color: var(--color-muted);
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
    }
    .sidebar-summary strong {
        font-size: 13px;
    }
    .file-list {
        min-height: 0;
        overflow: auto;
        padding: 8px;
    }
    .file-list button {
        width: 100%;
        display: grid;
        grid-template-columns: 30px minmax(0, 1fr);
        align-items: center;
        gap: 9px;
        padding: 10px;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        background: transparent;
        text-align: left;
        cursor: pointer;
    }
    .file-list button:hover {
        background: var(--color-hover);
    }
    .file-list button.active {
        border-color: var(--color-accent-soft);
        background: var(--color-accent-soft);
    }
    .file-state {
        width: 26px;
        height: 26px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        background: var(--color-warning-soft);
        color: var(--color-warning-deep);
        font-weight: 900;
    }
    .file-state.error {
        background: var(--color-danger-soft);
        color: var(--color-danger);
    }
    .file-state.clean {
        background: var(--color-success-soft);
        color: var(--color-success);
    }
    .file-copy {
        min-width: 0;
        display: grid;
        gap: 3px;
    }
    .file-copy strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 12px;
    }
    .file-copy small {
        color: var(--color-muted);
        font-size: 10px;
    }
    .pending-file {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 12px 10px;
        color: var(--color-muted);
        font-size: 11px;
        line-height: 1.4;
    }
    .report-panel {
        min-width: 0;
        min-height: 0;
        display: grid;
        grid-template-rows: auto auto auto auto minmax(0, 1fr);
        gap: 14px;
        padding: 18px 26px 24px;
        overflow: hidden;
    }
    .workspace-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }
    .report-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 20px;
    }
    .report-head h2 {
        margin: 4px 0;
        font-size: 21px;
        overflow-wrap: anywhere;
    }
    .report-head p {
        margin: 0;
        color: var(--color-muted);
        font-size: 12px;
        overflow-wrap: anywhere;
    }
    .result-badge {
        flex: 0 0 auto;
        padding: 7px 11px;
        border: 1px solid
            color-mix(in srgb, var(--color-warning) 35%, transparent);
        border-radius: 999px;
        background: var(--color-warning-soft);
        color: var(--color-warning-deep);
        font-size: 11px;
        font-weight: 800;
    }
    .result-badge.clean {
        border-color: color-mix(in srgb, var(--color-success) 30%, transparent);
        background: var(--color-success-soft);
        color: var(--color-success);
    }
    .metrics {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 10px;
    }
    .metrics article {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
        padding: 13px 15px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }
    .metrics span {
        color: var(--color-muted);
        font-size: 11px;
    }
    .metrics strong {
        font-size: 20px;
    }
    .metrics .error-metric strong {
        color: var(--color-danger);
    }
    .metrics .warning-metric strong {
        color: var(--color-warning-deep);
    }
    .issue-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
    }
    .issue-toolbar h3 {
        margin: 0;
        font-size: 14px;
    }
    .filter-tabs {
        display: flex;
        gap: 4px;
        padding: 3px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }
    .filter-tabs button {
        padding: 5px 9px;
        border: 0;
        border-radius: var(--radius-xs);
        background: transparent;
        color: var(--color-muted);
        font-size: 11px;
        cursor: pointer;
    }
    .filter-tabs button.active {
        background: var(--color-accent-soft);
        color: var(--color-accent-deep);
        font-weight: 800;
    }
    .issue-list {
        min-height: 0;
        display: grid;
        align-content: start;
        gap: 8px;
        overflow: auto;
        padding-right: 4px;
    }
    .issue-row {
        display: grid;
        grid-template-columns: 30px minmax(0, 1fr);
        gap: 10px;
        padding: 13px;
        border: 1px solid
            color-mix(in srgb, var(--color-warning) 35%, transparent);
        border-left: 3px solid var(--color-warning);
        border-radius: var(--radius-sm);
        background: var(--color-warning-soft);
    }
    .issue-row.error {
        border-color: color-mix(in srgb, var(--color-danger) 30%, transparent);
        border-left-color: var(--color-danger);
        background: var(--color-danger-soft);
    }
    .level-icon {
        width: 26px;
        height: 26px;
        display: grid;
        place-items: center;
        border-radius: var(--radius-xs);
        background: var(--color-warning-soft);
        color: var(--color-warning-deep);
        font-weight: 900;
    }
    .issue-row.error .level-icon {
        background: var(--color-danger-soft);
        color: var(--color-danger);
    }
    .issue-title {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
    }
    .issue-title strong {
        font-size: 12px;
    }
    .issue-title code {
        padding: 2px 5px;
        border-radius: var(--radius-xs);
        background: var(--color-canvas);
        color: var(--color-muted);
        font-size: 9px;
    }
    .issue-row p {
        margin: 5px 0 0;
        color: var(--color-text-soft);
        font-size: 12px;
        line-height: 1.5;
    }
    .issue-path {
        display: block;
        margin-top: 7px;
        color: var(--color-muted);
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: 10px;
        overflow-wrap: anywhere;
    }
    .clean-state,
    .no-filter-result {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 220px;
        padding: 30px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
        text-align: center;
    }
    .clean-state > span {
        width: 46px;
        height: 46px;
        display: grid;
        place-items: center;
        margin-bottom: 12px;
        border-radius: 50%;
        background: var(--color-success-soft);
        color: var(--color-success);
        font-size: 22px;
        font-weight: 900;
    }
    .clean-state p {
        margin: 7px 0 0;
        color: var(--color-muted);
        font-size: 12px;
    }
    .no-filter-result {
        min-height: 120px;
        color: var(--color-muted);
        font-size: 12px;
    }
    .floating-error {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 10;
        max-width: min(440px, calc(100vw - 36px));
        box-shadow: var(--shadow-md);
    }
    @media (max-width: 760px) {
        :global(body) {
            overflow: auto;
        }
        .diagnose-page {
            height: auto;
            min-height: 100dvh;
        }
        .eyebrow {
            display: none;
        }
        .secondary {
            display: none;
        }
        .result-workspace {
            display: block;
            overflow: visible;
        }
        .file-sidebar {
            display: block;
            border-right: 0;
            border-bottom: 1px solid var(--color-border);
        }
        .file-list {
            display: flex;
            gap: 6px;
            padding: 8px 12px;
            overflow-x: auto;
        }
        .file-list button {
            min-width: 210px;
        }
        .pending-file {
            min-width: 210px;
        }
        .report-panel {
            display: grid;
            min-height: 0;
            padding: 18px 14px 28px;
            overflow: visible;
        }
        .report-head {
            display: grid;
        }
        .result-badge {
            justify-self: start;
        }
        .metrics {
            grid-template-columns: repeat(2, 1fr);
        }
        .issue-toolbar {
            align-items: flex-start;
            flex-direction: column;
        }
        .issue-list {
            overflow: visible;
        }
    }
</style>
