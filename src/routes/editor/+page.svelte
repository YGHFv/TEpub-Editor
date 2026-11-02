<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { base } from "$app/paths";
    import { goto } from "$app/navigation";
    import {
        closeCurrentTab,
        tabIdFor,
        usesMultiWindow,
    } from "$lib/secondaryTabs";
    import {
        registerKeepAliveGuard,
        unregisterKeepAliveGuard,
    } from "$lib/keepAlive/dirtyGuard";
    import { platform } from "$lib/platform";
    import {
        isInHiddenView,
        onlyWhenActive,
        viewUrl,
    } from "$lib/keepAlive/viewState";

    // 同窗口保活：其它标签的页面也一直挂着，window 级事件要先判当前视图
    const activeOnly = onlyWhenActive();

    // 保活视图里页面常驻，window.location 会随别的标签跳转而变；
    // 本页的查询串在实例内固定（视图按 路径+查询串 区分）
    const ownUrl = viewUrl();
    // 本页在标签登记表里的 id（用 viewUrl，理由同 ownUrl）
    const ownTabId = tabIdFor(ownUrl.pathname, ownUrl.search);
    // 文本读写不走 fs 插件，统一使用自定义后端命令（platform.invoke 的
    // read_text_file / save_text_file）。
    import Editor from "$lib/Editor.svelte";
    import ChapterSidebar, {
        type TocNode,
    } from "$lib/editor/ChapterSidebar.svelte";
    import EditorToolbar from "$lib/editor/EditorToolbar.svelte";
    import SettingsDisplayTab from "$lib/editor/SettingsDisplayTab.svelte";
    import SettingsFontsTab, {
        type ImportedFontInfo,
    } from "$lib/editor/SettingsFontsTab.svelte";
    import SettingsTocTab, {
        type CustomRegexRule,
    } from "$lib/editor/SettingsTocTab.svelte";
    import SettingsApiTab, {
        type AiProviderConfig,
    } from "$lib/editor/SettingsApiTab.svelte";
    import SettingsAiTab from "$lib/editor/SettingsAiTab.svelte";
    import SettingsProofLogsTab, {
        type ProofLogInfo,
    } from "$lib/editor/SettingsProofLogsTab.svelte";
    import SettingsStylesTab, {
        type CssPropertyOption,
        type StyleBlock,
        type StyleTemplateInfo,
    } from "$lib/editor/SettingsStylesTab.svelte";
    import SettingsHistoryTab, {
        type HistoryMeta,
    } from "$lib/editor/SettingsHistoryTab.svelte";
    import ContextMenu from "$lib/ContextMenu.svelte";
    import SettingsShell from "$lib/SettingsShell.svelte";
    import TagsEditor from "$lib/TagsEditor.svelte";
    import CustomSelect from "$lib/CustomSelect.svelte";
    import Toast from "$lib/Toast.svelte";
    import { toastError } from "$lib/toast";
    import {
        formatDateTimeLocalized,
        formatTimeLocalized,
        t,
    } from "$lib/i18n.svelte";
    import {
        applyTheme as applyGlobalTheme,
        loadAppSettings as loadGlobalAppSettings,
        saveAppSettings as saveGlobalAppSettings,
        type UiTheme,
    } from "$lib/appSettings";
    import {
        DEFAULT_VOLUME_REGEX,
        DEFAULT_CHAPTER_REGEX,
        DEFAULT_META_VOLUME_REGEX,
        DEFAULT_META_BODY_REGEX,
        TOC_PRESET_PATTERNS,
        buildTitlePrefixRegex,
    } from "$lib/tocRegexPresets";
    import {
        applyTitleRewrite,
        applyBuiltinRegexPreview,
        applyChineseConvertPreview,
        buildProofPreviewSummary,
        buildBuiltinRegexPreview,
        buildChineseConvertPreview,
        buildTitleRewritePreview,
        convertChineseText,
        getChineseScriptProfile,
        PROOF_BUILTIN_REGEX_RULES,
        type ProofBuiltinRuleId,
        type ProofConvertDirection,
        type ProofConvertPreviewRow,
        type ProofNumberStyle,
        type ProofRegexPreviewRow,
        type ProofTitlePreviewRow,
        type ProofTitleScope,
        type ProofTitleRewriteOptions,
        type ProofTocNode,
        type ProofTransformResult,
    } from "$lib/textProofing";
    import {
        APP_SETTINGS_KEY,
        CRASH_RECOVERY_KEY,
        windowPosKey,
        aiProofingCacheKey,
        manualTitleOverridesKey,
    } from "$lib/storageKeys";
    // 移动端判定与 CSS 用同一个真源：宽度断点漏掉横屏手机（844px）
    import { isPhoneLayout } from "$lib/clientProfile";

    // --- [1. 完整的接口定义] ---
    interface RawChapter {
        title: string;
        line_number: number;
        level: number;
        is_meta: boolean;
        word_count: number;
    }
    interface MatchLocation {
        line: number;
        start_char: number;
        end_char: number;
    }
    interface SearchResult {
        found: boolean;
        count: number;
        matches: MatchLocation[];
    }
    interface CoverSearchResult {
        id: string;
        title: string;
        author: string;
        image_url: string;
        page_url: string;
        source: string;
        preferred: boolean;
    }
    interface FlatNode {
        id: string;
        line: number;
        parentId?: string;
        title: string;
        type: "Volume" | "Chapter" | "Meta";
        word_count: number;
        level?: number;
    }
    type EpubAsset = {
        name: string;
        path: string;
        category: string;
        role?: string;
    };
    type StyleTemplateContent = {
        id: string;
        name: string;
        main_css: string;
        is_builtin: boolean;
    };
    interface CheckItem {
        id: string;
        title: string;
        line: number;
        msg: string;
        val: number | string;
        parentId?: string;
    }
    interface AiProofingConfig {
        enabled: boolean;
        baseUrl: string;
        apiKey: string;
        model: string;
        temperature: number;
        maxChapterChars: number;
        responseTimeoutSec: number;
        autoApprove: boolean;
        extraPrompt: string;
    }
    interface TxtAiProofingConfig {
        providerId: string;
        approvalProviderId: string;
    }
    interface LibraryAiMatchConfig {
        providerId: string;
        extraPrompt: string;
    }
    interface LibraryConfig {
        aiProofing?: AiProofingConfig;
        aiProviders?: AiProviderConfig[];
        txtAiProofing?: TxtAiProofingConfig;
        libraryAiMatch?: LibraryAiMatchConfig;
        txtEditorCloseAction?: "exit" | "library";
    }
    interface LibraryData {
        config: LibraryConfig;
        books?: unknown[];
    }
    interface AiProofingResponse {
        content: string;
    }
    interface AiProofingSuggestion {
        original: string;
        replacement: string;
        reason: string;
        type: string;
        confidence: number;
    }
    interface AiProofingApproval {
        original: string;
        approved: boolean;
        reason?: string;
    }
    interface AiProofingRow extends AiProofingSuggestion {
        id: string;
        chapterTitle: string;
        fullChapterRemoval?: boolean;
        lineStart: number;
        startChar: number;
        endChar: number;
        globalStart: number;
        globalEnd: number;
    }
    type AiProofingScope = "current" | "volume" | "all";
    interface AiProofingChapterRange {
        id: string;
        title: string;
        parentId?: string;
        startLine: number;
        endLine: number;
        startOffset: number;
        text: string;
    }
    interface AiProofingCacheState {
        filePath: string;
        contentMd5: string;
        savedAt: number;
        model: string;
        scope: AiProofingScope;
        view: "suggestions" | "approval" | "log";
        rows: AiProofingRow[];
        selectedIds: string[];
        logs: string[];
        approvalBatches?: AiApprovalAppliedBatch[];
        message: string;
        logPath?: string;
    }
    interface AiApprovalAppliedBatch {
        id: string;
        chapterTitle: string;
        rows: AiProofingRow[];
        beforeText: string;
        afterText: string;
        appliedAt: number;
        reverted: boolean;
        revertedRowIds?: string[];
    }
    type ManualTitleKind = "Volume" | "Chapter" | "Ignore";
    interface ManualTitleOverrideEntry {
        kind: ManualTitleKind;
        line: number;
        title: string;
        prevTitle?: string;
        nextTitle?: string;
    }

    // --- [2. 默认配置 (三大正则回归 & 新增动态生成规则)] ---
    // 这几条正则同时被 web 的 TXT 编辑器（/toolbox/text-editor）的设置面板
    // 使用，统一放在 $lib/tocRegexPresets，避免两边各抄一份后漂移。
    const LEGACY_VOLUME_REGEX =
        "^\\s*第[零〇一二两三四五六七八九十百千万0-9]+\\s*[卷部].*";
    const LEGACY_CHAPTER_REGEX =
        "^\\s*(?:第\\s*[一二两三四五六七八九十零〇百千万0-9]+\\s*(?:[章节]|回(?:[^合]|$))|Chapter\\s*\\d+).*";

    const DEFAULT_SETTINGS = {
        customRegexRules: [
            { level: 1, pattern: DEFAULT_META_VOLUME_REGEX },
            { level: 1, pattern: DEFAULT_VOLUME_REGEX },
            { level: 3, pattern: DEFAULT_META_BODY_REGEX },
            { level: 3, pattern: DEFAULT_CHAPTER_REGEX },
        ] as CustomRegexRule[],
        wordCountMinThreshold: 2000,
        wordCountMaxThreshold: 6000,
        wordCountThreshold: 6000,
        clearHistoryOnSave: false,
        defaultEpubStyles: { "main.css": "", "font.css": "" },
        selectedStyleTemplateId: "builtin",
        subsetFonts: false,
        uiTheme: "system" as UiTheme,
        wordWrap: true,
        showWhitespace: false,
        showLineBreaks: false,
        // Legacy fallbacks for compatibility
        volRegex: DEFAULT_VOLUME_REGEX,
        chapRegex: DEFAULT_CHAPTER_REGEX,
        metaRegex: DEFAULT_META_VOLUME_REGEX,
    };

    const DEFAULT_AI_PROOFING: AiProofingConfig = {
        enabled: false,
        baseUrl: "https://api.openai.com/v1",
        apiKey: "",
        model: "gpt-4o-mini",
        temperature: 0.1,
        maxChapterChars: 12000,
        responseTimeoutSec: 300,
        autoApprove: false,
        extraPrompt: "",
    };

    const DEFAULT_TXT_AI_PROOFING: TxtAiProofingConfig = {
        providerId: "",
        approvalProviderId: "",
    };

    const AI_PROOFING_SYSTEM_PROMPT = `你是网文小说文本校对助手。必须保守、精确，只处理确定的问题，不改变作者文风、人称、剧情、人物设定和叙述节奏。

校对标准：
一、标点符号类：
1. 网文中文正文中不应出现大部分半角标点，例如 , ! ? ; 以及不分左右的英文半角引号 " "。英文中括号 [] 应改为【】。破折号错误写作 —、一一、--、一— 等时，必须结合上下文确认确实应为破折号后才改为——。&、%、反斜杠等应转全角。
2. 允许的半角符号：英文词汇中的连接符 -；@#$^* 用于代替粗口；小数点；分数斜杠如 1/2。
3. 省略号只允许标准完整省略号……。不允许单个…、英文省略号...、两个及以上句号代替省略号。两个句号需要结合上下文判断。
4. 不允许嵌套双引号，内层引号应使用单引号。
5. 单引号不能独用，只能包含在双引号内。
6. 所有左右引号、括号都应匹配。
7. 禁止逗号句号等不规则标点连用。例外：？！、！？、……？、……！允许；？……、！……不允许。

二、需要删除：
1. 删除广告，包括章节开头宣传语、正文乱码、平台来源、QQ群号及其谐音/生僻字散布形式。
2. 删除章末或章首非剧情作者碎碎念，如求票、求收藏、PS 等；无 PS 标识也要根据上下文判断。
3. 删除防盗暗码：括号内三个无意义汉字组合，如（诺德好）；双引号内连续中文数字；正文中无意义阿拉伯数字或小数，如“夕阳下594赛跑”“夕阳下5.4赛跑”。必须区分真实剧情数字。
4. 如果整个章节明显不是剧情正文，而是请假条、上架感言、完结感言、作者的话、求票公告、更新说明等，应提出移除整章建议。此类建议 type 使用 remove_chapter，original 可填写章节标题或整章开头片段，replacement 为空。

三、需要修改：
1. 修正常见成语、短语错别字。
2. 修正错误的“的地得”。
3. 删除错误赘写叠字，如“我的的东西”。
4. 繁体字全部改为简体字，唯一例外是“薙”字不可改。
5. 中文之间不能出现普通空格。专有名词内部空格改为间隔号，例如【终极 龙炎炮】改为【终极·龙炎炮】。
6. 禁止硬回车。谨慎判断没有正确段尾标点的段落，是硬回车则合并，是漏标点则补标点。

只返回 JSON 对象，不要返回 Markdown。格式：
{"suggestions":[{"original":"原文中的精确片段；整章移除时可填章节标题或整章开头片段","replacement":"替换后的片段，删除则为空字符串","reason":"简短原因","type":"punctuation|delete|remove_chapter|typo|grammar|spacing|linebreak|traditional|other","confidence":0.0}]}
要求：
1. original 必须是本章原文中连续存在的精确片段。
2. 最多返回 20 条最高置信建议，reason 必须少于 40 个中文字符。
3. 保留段首缩进、空行、表情符号、颜文字、特殊符号、系统提示符号和括号内设定说明，不得把它们当乱码删除。
4. 人名、地名、专有名词、技能名、魔法名、等级名、角色口癖，除非上下文明确写错且可证明，否则不要修改。
5. 不要把“如同/好像/仿佛/似乎/大概/也许”等风格表达强行改成更直白的词。
6. 不要输出整章删除建议，除非整章几乎全是非正文公告/请假/感言，且没有连续剧情内容。
7. 不能确定的问题不要输出。`;

    const AI_APPROVAL_SYSTEM_PROMPT = `你是小说校对建议审批助手。你只判断给定建议是否应该自动应用。
审批原则：
1. 只批准确定无争议、不会改变剧情/设定/文风的建议。
2. 标点规范、明确错别字、明显重复字可批准。
3. 涉及用词风格、专有名词、战力设定、作者有意表达、剧情含义变化的建议必须拒绝。
4. 章删、广告删除、作者碎碎念删除，只有明显非正文时才批准。
5. 删除表情符号、颜文字、特殊符号、括号内设定说明、段首缩进的建议必须拒绝。
只返回 JSON，不要 Markdown。格式：
{"decisions":[{"original":"建议里的 original","approved":true,"reason":"少于20字"}]}`;

    /* 预设表移到 $lib/tocRegexPresets，与 web 的 TXT 编辑器共用一份 */

    function normalizeAiProofingConfig(
        config: Partial<AiProofingConfig> | undefined,
    ): AiProofingConfig {
        const merged = { ...DEFAULT_AI_PROOFING, ...(config || {}) };
        merged.enabled = Boolean(merged.enabled);
        merged.baseUrl = String(
            merged.baseUrl || DEFAULT_AI_PROOFING.baseUrl,
        ).trim();
        merged.apiKey = String(merged.apiKey || "");
        merged.model = String(merged.model || DEFAULT_AI_PROOFING.model).trim();
        merged.temperature = Math.max(
            0,
            Math.min(
                1,
                Number(merged.temperature) || DEFAULT_AI_PROOFING.temperature,
            ),
        );
        merged.maxChapterChars = Math.max(
            1000,
            Math.floor(
                Number(merged.maxChapterChars) ||
                    DEFAULT_AI_PROOFING.maxChapterChars,
            ),
        );
        merged.responseTimeoutSec = Math.max(
            30,
            Math.min(
                1800,
                Math.floor(
                    Number(merged.responseTimeoutSec) ||
                        DEFAULT_AI_PROOFING.responseTimeoutSec,
                ),
            ),
        );
        merged.autoApprove = Boolean(merged.autoApprove);
        merged.extraPrompt = String(merged.extraPrompt || "");
        return merged;
    }

    function createAiProviderFromProofing(
        config: AiProofingConfig,
    ): AiProviderConfig {
        return {
            id: newAiProviderId(),
            name: config.model || "默认 API",
            kind: "text",
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            model: config.model,
            temperature: config.temperature,
        };
    }

    function normalizeAiProvider(
        provider: Partial<AiProviderConfig> | undefined,
        index = 0,
    ): AiProviderConfig {
        const id = String(provider?.id || `provider-${index + 1}`).trim();
        const model = String(
            provider?.model || DEFAULT_AI_PROOFING.model,
        ).trim();
        return {
            id,
            name: String(provider?.name || model || `API ${index + 1}`).trim(),
            kind: provider?.kind === "image" ? "image" : "text",
            baseUrl: String(
                provider?.baseUrl || DEFAULT_AI_PROOFING.baseUrl,
            ).trim(),
            apiKey: String(provider?.apiKey || ""),
            model,
            temperature: Math.max(
                0,
                Math.min(
                    1,
                    Number(provider?.temperature) ||
                        DEFAULT_AI_PROOFING.temperature,
                ),
            ),
        };
    }

    function normalizeAiProviders(
        config: LibraryConfig | undefined,
        fallback: AiProofingConfig,
    ) {
        const providers = (config?.aiProviders || [])
            .filter((item) => item?.kind !== "image")
            .map(normalizeAiProvider)
            .filter((item) => item.id);
        if (providers.length > 0) return providers;
        if (fallback.apiKey) {
            return [createAiProviderFromProofing(fallback)];
        }
        return [];
    }

    function providerToProofingConfig(
        provider: AiProviderConfig | undefined,
        base: AiProofingConfig,
    ) {
        const normalized = normalizeAiProvider(provider, 0);
        return normalizeAiProofingConfig({
            ...base,
            baseUrl: normalized.baseUrl,
            apiKey: normalized.apiKey,
            model: normalized.model,
            temperature: normalized.temperature,
        });
    }

    function findAiProvider(providerId: string) {
        return (
            aiProviders.find((provider) => provider.id === providerId) ||
            aiProviders[0]
        );
    }

    function proofingConfigForProvider(providerId: string) {
        return providerToProofingConfig(
            findAiProvider(providerId),
            aiProofingConfig,
        );
    }

    function newAiProviderId() {
        return `provider-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    }

    function createBlankAiProvider(
        seed: Partial<AiProviderConfig> = {},
    ): AiProviderConfig {
        return normalizeAiProvider(
            {
                id: seed.id || newAiProviderId(),
                name: seed.name || "新 API",
                kind: "text",
                baseUrl: seed.baseUrl || DEFAULT_AI_PROOFING.baseUrl,
                apiKey: seed.apiKey || "",
                model: seed.model || DEFAULT_AI_PROOFING.model,
                temperature:
                    seed.temperature ?? DEFAULT_AI_PROOFING.temperature,
            },
            aiProviders.length,
        );
    }

    function getUrlFileParam() {
        try {
            const f = ownUrl.searchParams.get("file");
            return f || null;
        } catch (e) {
            console.warn("解析 URL ?file= 失败:", e);
            return null;
        }
    }

    function isLegacyLooseMetaRegex(pattern: string | undefined) {
        if (!pattern) return false;
        const compact = pattern.replace(/\s+/g, "");
        return (
            compact ===
                "^\\s*(内容)?(简介|序[章言]?|前言|楔子|后记|完本感言).*" ||
            (compact.includes("序[章言]?") &&
                compact.includes("简介") &&
                compact.endsWith(".*"))
        );
    }

    function normalizeTocRegexRules(rule: any): CustomRegexRule[] {
        let level = Number(rule?.level ?? 3);
        let pattern = String(rule?.pattern ?? "");

        if (typeof rule?.type === "string") {
            level = rule.type === "Volume" || rule.type === "Meta" ? 1 : 3;
        }

        if (isLegacyLooseMetaRegex(pattern)) {
            return [
                { level: 1, pattern: DEFAULT_META_VOLUME_REGEX },
                { level: 3, pattern: DEFAULT_META_BODY_REGEX },
            ];
        }

        if (pattern === LEGACY_VOLUME_REGEX) {
            level = 1;
            pattern = DEFAULT_VOLUME_REGEX;
        }

        if (pattern === LEGACY_CHAPTER_REGEX) {
            level = 3;
            pattern = DEFAULT_CHAPTER_REGEX;
        }

        if (pattern.includes("[章回]")) {
            pattern = pattern.replace("[章回]", "(?:[章节]|回(?:[^合]|$))");
        }

        return [{ level, pattern }];
    }

    // 目录正则 tab 的规则操作统一走拷贝赋值（新数组 + 变更项新对象），
    // 避免原地 splice/push/字段改写穿过 runes prop 后因引用相等不触发更新。
    // buildTitlePrefixRegex / TOC_PRESET_PATTERNS 见 $lib/tocRegexPresets。

    function addTocPrefixRule(level: number, prefix: string) {
        appSettings.customRegexRules = [
            ...appSettings.customRegexRules,
            { level, pattern: buildTitlePrefixRegex(prefix) },
        ];
    }

    /** 正则 tab 显示的行 = 已保存规则 + 未落盘的空行 */
    $: tocRegexRows = [...appSettings.customRegexRules, ...draftTocRegexRules];

    function updateTocRegexRule(
        index: number,
        patch: Partial<CustomRegexRule>,
    ) {
        const persisted = appSettings.customRegexRules.length;
        if (index < persisted) {
            appSettings.customRegexRules = appSettings.customRegexRules.map(
                (rule, idx) => (idx === index ? { ...rule, ...patch } : rule),
            );
            return;
        }
        // 编辑的是草稿行：填上内容才并入正式列表，否则保存时会丢掉空行
        const draftIndex = index - persisted;
        const next = draftTocRegexRules.map((rule, idx) =>
            idx === draftIndex ? { ...rule, ...patch } : rule,
        );
        const draft = next[draftIndex];
        if (draft && draft.pattern.trim()) {
            appSettings.customRegexRules = [
                ...appSettings.customRegexRules,
                draft,
            ];
            draftTocRegexRules = next.filter((_, idx) => idx !== draftIndex);
            return;
        }
        draftTocRegexRules = next;
    }

    function removeTocRegexRule(index: number) {
        const persisted = appSettings.customRegexRules.length;
        if (index >= persisted) {
            draftTocRegexRules = draftTocRegexRules.filter(
                (_, idx) => idx !== index - persisted,
            );
            return;
        }
        appSettings.customRegexRules = appSettings.customRegexRules.filter(
            (_, idx) => idx !== index,
        );
    }

    function resetTocRegexRules() {
        draftTocRegexRules = [];
        appSettings.customRegexRules = [
            { level: 1, pattern: DEFAULT_META_VOLUME_REGEX },
            { level: 1, pattern: DEFAULT_SETTINGS.volRegex },
            { level: 3, pattern: DEFAULT_META_BODY_REGEX },
            { level: 3, pattern: DEFAULT_SETTINGS.chapRegex },
        ];
    }

    /**
     * 刚点「新增正则」还没填内容的空行。
     *
     * 不能直接塞进 customRegexRules：空正则能匹配每一行，扫目录时会把全书
     * 切成章；保存时它也会被写进设置。空行只留在内存里，等用户敲进第一个
     * 字符再并入正式列表（与工具箱 → 目录正则的处理保持一致）。
     */
    let draftTocRegexRules: CustomRegexRule[] = [];

    function addTocRegexRule() {
        draftTocRegexRules = [...draftTocRegexRules, { level: 3, pattern: "" }];
    }

    function isLikelyTocTitle(title: string, level: number) {
        const trimmed = title.trim();
        if (!trimmed) return false;

        // Old loose "序" rules used to catch normal prose such as "序列8时...".
        if (level === 1 && /^序(?!\s*(?:章|言)?\s*(?:[:：]|$))/.test(trimmed)) {
            return false;
        }

        // A legitimate "序列8" heading should stop after the number or use a separator.
        // "序列8时..." / "序列7后..." are prose and should not become TOC entries.
        if (
            /^序列\s*[0-9零〇一二两三四五六七八九十百千万]+[\u4e00-\u9fff]/.test(
                trimmed,
            ) &&
            !/^序列\s*[0-9零〇一二两三四五六七八九十百千万]+(?:\s|[:：、.．\-—]|$)/.test(
                trimmed,
            )
        ) {
            return false;
        }

        const chapterTail = trimmed.match(
            /^第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*(章|节|回)(\S?)/,
        );
        if (chapterTail) {
            const keyword = chapterTail[1]; // 章 / 节 / 回
            const nextChar = chapterTail[2];

            // "第X节" immediately followed by Chinese text (no separator) is almost
            // always prose (e.g. 第二节课, 第一节内容), not a section heading.
            if (keyword === "节" && nextChar && /^[一-鿿]/.test(nextChar)) {
                return false;
            }

            if (
                nextChar &&
                !/^[：:、.．\-—]/.test(nextChar) &&
                /^[的了时侯候后前中里内外上下来去得地着过将把被与和及都也才只能已会在是有为对从用以课程数次目期]/.test(
                    nextChar,
                )
            ) {
                return false;
            }
        }

        const volumeTail = trimmed.match(
            /^第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*(卷|部)(\S?)/,
        );
        if (level === 1 && volumeTail) {
            const nextChar = volumeTail[2];
            if (
                nextChar &&
                !/^[：:、.．\-—]/.test(nextChar) &&
                /^[的和与及是在有把被将就都也却但而或想写看说讲]/.test(nextChar)
            ) {
                return false;
            }
        }

        return true;
    }

    // --- [3. 核心状态] ---
    let filePath = "请打开一本小说...";
    let fileContent = "";
    let tocTree: TocNode[] = [];
    let flatToc: FlatNode[] = [];
    let manualTitleOverrides: Record<string, ManualTitleOverrideEntry> = {};
    let stats = { volumes: 0, chapters: 0 };
    let activeChapterId = "";
    let userCollapsedVolumeKeys = new Set<string>();
    let editorComponent: Editor;

    // 手机形态下侧栏是覆盖层（见下面 phone 的 CSS），一进来就展开等于
    // 一屏只有目录、看不见正文。首帧就按同一个真源定成收起；
    // onMount 里的宽度判断仍然保留，覆盖 `?view=desktop` 之类的边界。
    let showSidebar = !isPhoneLayout(); // State
    // [Removed duplicate declarations]
    let isLoading = false;
    let isLoadingFile = false;
    let isModified = false;
    let isSaving = false;
    let isMobile = false;
    // 导航锁：点击目录跳转时暂时屏蔽滚动监听，防止目录乱跳
    let isNavigating = false;
    let scrollTimeout: any = null;
    let navTimer: any = null;
    let hasInitialized = false;

    // 面板显示状态
    let showSettingsPanel = false;
    let settingsActiveTab:
        | "display"
        | "fonts"
        | "styles"
        | "toc"
        | "api"
        | "ai"
        | "proofLogs"
        | "history" = "display";
    const editorSettingsTabs = [
        { id: "display", label: "显示" },
        { id: "fonts", label: "字体" },
        { id: "styles", label: "样式" },
        { id: "toc", label: "目录" },
        { id: "api", label: "API 配置" },
        { id: "ai", label: "智能校对" },
        { id: "proofLogs", label: "校对日志" },
        { id: "history", label: "历史版本" },
    ];
    let showEpubModal = false;
    let showCheckPanel = false;
    let showProofPanel = false;
    let showHistoryPanel = false;
    let showRestoreConfirm = false;
    let showStyleSourceEditor = false;
    let restoreTargetSnapshot: any = null;
    let epubGenerationStatus: "idle" | "generating" | "success" = "idle";
    let tocPrefixLevel = 3;
    let tocPrefixText = "";

    // 功能数据
    let epubMeta = {
        title: "书名",
        creator: "作者",
        publisher: "",
        date: new Date().toISOString().split("T")[0],
        uuid: crypto.randomUUID(),
        md5: "",
        cover_path: "",
        description: "",
        tags: [] as string[],
        styles: { "main.css": "", "font.css": "" },
        assets: [] as EpubAsset[],
    };
    let coverPreviewUrl: string | null = null;
    let coverSearchResults: CoverSearchResult[] = [];
    let coverSearchMessage = "";
    let isCoverSearching = false;
    let isCoverApplying = false;
    let showAdvancedEpub = false;
    let customMetadata: { key: string; value: string }[] = [];
    let appSettings = { ...DEFAULT_SETTINGS };
    let historyList: HistoryMeta[] = [];
    let proofLogList: ProofLogInfo[] = [];
    let selectedProofLogPath = "";
    let selectedProofLogContent = "";
    let proofLogMessage = "";
    let importedFonts: ImportedFontInfo[] = [];
    let isImportingFont = false;
    let renamingFontFileName = "";
    let deletingFontFileName = "";
    let fontSettingsMessage = "";
    let styleTemplates: StyleTemplateInfo[] = [];
    let isImportingStyleTemplate = false;
    let isSavingStyleTemplate = false;
    let styleSettingsMessage = "";
    let currentStyleTemplateId = "builtin";
    let currentStyleTemplateName = "内置模板";
    let selectedStyleTemplateCss = "";
    let styleSourceDraft = "";
    let styleTemplateExtraCss = "";
    let stylePanelBaselineCss = "";

    const BUILTIN_FONT_FAMILY_OPTIONS: CssPropertyOption[] = [
        {
            label: "Maintext / 宋体",
            value: `"Maintext", "DK-SONGTI", "st", "宋体", "zw", sans-serif`,
        },
        { label: "Title / 黑体", value: `"Title", "黑体", sans-serif` },
        { label: "系统宋体", value: `"宋体", SimSun, serif` },
        { label: "系统黑体", value: `"黑体", SimHei, sans-serif` },
        { label: "系统楷体", value: `"楷体", KaiTi, serif` },
    ];
    $: fontFamilyOptions = [
        ...BUILTIN_FONT_FAMILY_OPTIONS,
        ...importedFonts.map((font) => ({
            label: `${font.family} / 已导入`,
            value: font.css_value,
        })),
    ];
    const LINE_HEIGHT_OPTIONS: CssPropertyOption[] = [
        { label: "紧凑 130%", value: "130%" },
        { label: "标准 150%", value: "150%" },
        { label: "舒展 170%", value: "170%" },
        { label: "宽松 1.8", value: "1.8" },
    ];
    const TEXT_ALIGN_OPTIONS: CssPropertyOption[] = [
        { label: "两端对齐", value: "justify" },
        { label: "左对齐", value: "left" },
        { label: "居中", value: "center" },
        { label: "右对齐", value: "right" },
    ];
    const STYLE_BLOCK_DEFAULTS: StyleBlock[] = [
        {
            id: "book-body",
            title: "正文页面",
            selector: "body.te-book-body, body.te-chapter-page",
            note: "全书页面基础样式",
            accent: "#a6781d",
            properties: [
                {
                    label: "字体",
                    name: "font-family",
                    value: `"Maintext", "DK-SONGTI", "st", "宋体", "zw", sans-serif`,
                    options: BUILTIN_FONT_FAMILY_OPTIONS,
                },
                {
                    label: "行间距",
                    name: "line-height",
                    value: "130%",
                    options: LINE_HEIGHT_OPTIONS,
                },
                { label: "左侧外边距", name: "margin-left", value: "1%" },
                { label: "右侧外边距", name: "margin-right", value: "1%" },
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "justify",
                    options: TEXT_ALIGN_OPTIONS,
                },
                {
                    label: "颜色",
                    name: "background-color",
                    value: "transparent",
                    color: true,
                },
            ],
        },
        {
            id: "paragraph",
            title: "正文段落",
            selector: "p.te-paragraph",
            note: "正文段落",
            accent: "#a6781d",
            properties: [
                {
                    label: "字体",
                    name: "font-family",
                    value: `"DK-SONGTI", "st", "宋体", "zw", sans-serif`,
                    options: BUILTIN_FONT_FAMILY_OPTIONS,
                },
                {
                    label: "行间距",
                    name: "line-height",
                    value: "130%",
                    options: LINE_HEIGHT_OPTIONS,
                },
                { label: "左侧外边距", name: "margin-left", value: "1%" },
                { label: "右侧外边距", name: "margin-right", value: "1%" },
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "justify",
                    options: TEXT_ALIGN_OPTIONS,
                },
                { label: "首行缩进", name: "text-indent", value: "2em" },
            ],
        },
        {
            id: "cover",
            title: "封面",
            selector: "body.te-cover-page, .te-cover-wrap",
            note: "封面页容器与封面图区域",
            accent: "#3d8c8a",
            properties: [
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "center",
                    options: TEXT_ALIGN_OPTIONS,
                },
                { label: "上边距", name: "margin-top", value: "3em" },
                { label: "下边距", name: "margin-bottom", value: "1em" },
            ],
        },
        {
            id: "cover-image",
            title: "封面图",
            selector: ".te-cover-image",
            note: "封面图片",
            accent: "#3d8c8a",
            hiddenInBlockEditor: true,
            properties: [
                { label: "宽度", name: "width", value: "40%" },
                {
                    label: "阴影",
                    name: "box-shadow",
                    value: "3px 3px 3px #535353",
                },
                { label: "下边距", name: "margin-bottom", value: "0.5em" },
            ],
        },
        {
            id: "production-note",
            title: "制作说明",
            selector: ".te-production-card",
            note: "制作说明页主卡片",
            accent: "#8d6c42",
            properties: [
                {
                    label: "外边距",
                    name: "margin",
                    value: "10% 7.25% 2.75% 7.25%",
                },
                { label: "内边距", name: "padding", value: "5.25%" },
                { label: "边框", name: "border", value: "1.5px solid #6C322D" },
                { label: "圆角", name: "border-radius", value: "5px" },
                {
                    label: "颜色",
                    name: "background-color",
                    value: "var(--color-surface-raised)",
                    color: true,
                },
                {
                    label: "背景图",
                    name: "background",
                    value: "url(../Images/production-card-bg.jpg) no-repeat top left",
                    hiddenInBlockEditor: true,
                },
                {
                    label: "背景尺寸",
                    name: "background-size",
                    value: "35% auto",
                    hiddenInBlockEditor: true,
                },
            ],
        },
        {
            id: "intro",
            title: "内容简介",
            selector: "body.te-intro-page",
            note: "内容简介/简介页面",
            accent: "#3e7dbb",
            properties: [
                {
                    label: "颜色",
                    name: "background-color",
                    value: "transparent",
                    color: true,
                },
                {
                    label: "颜色",
                    name: "border-color",
                    value: "rgba(83, 83, 83, 0.5)",
                    color: true,
                },
                { label: "边框宽度", name: "border-width", value: "0.4em" },
            ],
        },
        {
            id: "intro-title",
            title: "简介标题",
            selector: ".te-intro-title",
            note: "内容简介标题",
            accent: "#3e7dbb",
            properties: [
                {
                    label: "字体",
                    name: "font-family",
                    value: `"哥特宋"`,
                    options: BUILTIN_FONT_FAMILY_OPTIONS,
                },
                { label: "字号", name: "font-size", value: "125%" },
                { label: "颜色", name: "color", value: "#00008B", color: true },
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "left",
                    options: TEXT_ALIGN_OPTIONS,
                },
                { label: "外边距", name: "margin", value: "0.3em 0 0.5em 0" },
                { label: "缩进", name: "text-indent", value: "0" },
            ],
        },
        {
            id: "volume-title",
            title: "卷序",
            selector: ".te-volume-title",
            note: "卷序",
            accent: "#cc5f8c",
            properties: [
                {
                    label: "字体",
                    name: "font-family",
                    value: `"哥特宋", serif`,
                    options: BUILTIN_FONT_FAMILY_OPTIONS,
                },
                { label: "字号", name: "font-size", value: "1.2em" },
                { label: "颜色", name: "color", value: "#59bde6", color: true },
                { label: "字重", name: "font-weight", value: "600" },
                { label: "外边距", name: "margin", value: "2em 0 1em 0" },
                { label: "缩进", name: "text-indent", value: "0em" },
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "center",
                    options: TEXT_ALIGN_OPTIONS,
                },
                {
                    label: "行间距",
                    name: "line-height",
                    value: "130%",
                    options: LINE_HEIGHT_OPTIONS,
                },
            ],
        },
        {
            id: "volume-subtitle",
            title: "卷名",
            selector: ".te-volume-subtitle",
            note: "卷名",
            accent: "#cc5f8c",
            properties: [
                {
                    label: "字体",
                    name: "font-family",
                    value: `"哥特宋", serif`,
                    options: BUILTIN_FONT_FAMILY_OPTIONS,
                },
                { label: "字号", name: "font-size", value: "1.2em" },
                { label: "颜色", name: "color", value: "#59bde6", color: true },
                { label: "外边距", name: "margin", value: "0em 0em 1em 0em" },
                { label: "缩进", name: "text-indent", value: "0em" },
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "center",
                    options: TEXT_ALIGN_OPTIONS,
                },
                {
                    label: "行间距",
                    name: "line-height",
                    value: "110%",
                    options: LINE_HEIGHT_OPTIONS,
                },
            ],
        },
        {
            id: "volume-head-image",
            title: "卷头图",
            selector: ".te-volume-head-image",
            note: "定义后高级选项会出现卷头图图片槽",
            accent: "#cc5f8c",
            hiddenInBlockEditor: true,
            properties: [
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "center",
                    options: TEXT_ALIGN_OPTIONS,
                },
                { label: "外边距", name: "margin", value: "0.5em" },
                { label: "缩进", name: "text-indent", value: "0" },
            ],
        },
        {
            id: "volume-head-img",
            title: "卷头图片",
            selector: ".te-volume-head-img",
            note: "卷页顶部图片本体",
            accent: "#cc5f8c",
            hiddenInBlockEditor: true,
            properties: [
                { label: "宽度", name: "width", value: "70%" },
                { label: "最大宽度", name: "max-width", value: "100%" },
                { label: "显示", name: "display", value: "inline-block" },
            ],
        },
        {
            id: "chapter-title",
            title: "章节标题",
            selector: ".te-chapter-title",
            note: "章节序号与标题容器",
            accent: "#5c7fbf",
            properties: [
                {
                    label: "字体",
                    name: "font-family",
                    value: `"黑体", sans-serif`,
                    options: BUILTIN_FONT_FAMILY_OPTIONS,
                },
                { label: "字号", name: "font-size", value: "1.2em" },
                { label: "颜色", name: "color", value: "#c2181e", color: true },
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "center",
                    options: TEXT_ALIGN_OPTIONS,
                },
                { label: "字重", name: "font-weight", value: "900" },
                { label: "外边距", name: "margin", value: "2em 0 3em 0" },
            ],
        },
        {
            id: "chapter-number",
            title: "章节序号",
            selector: ".te-chapter-number",
            note: "章节序号徽标",
            accent: "#d48035",
            properties: [
                {
                    label: "字体",
                    name: "font-family",
                    value: `"黑体", sans-serif`,
                    options: BUILTIN_FONT_FAMILY_OPTIONS,
                },
                { label: "字号", name: "font-size", value: "0.8em" },
                { label: "颜色", name: "color", value: "#413245", color: true },
                {
                    label: "行间距",
                    name: "line-height",
                    value: "130%",
                    options: LINE_HEIGHT_OPTIONS,
                },
                { label: "字重", name: "font-weight", value: "900" },
                { label: "内边距", name: "padding", value: "0" },
            ],
        },
        {
            id: "chapter-head-image",
            title: "章节头图",
            selector: ".te-chapter-head-image",
            note: "章节页顶部图片容器",
            accent: "#5c7fbf",
            hiddenInBlockEditor: true,
            properties: [
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "left",
                    options: TEXT_ALIGN_OPTIONS,
                },
                { label: "外边距", name: "margin", value: "0" },
                { label: "缩进", name: "text-indent", value: "0em" },
                { label: "出血", name: "duokan-bleed", value: "lefttopright" },
            ],
        },
        {
            id: "chapter-head-img",
            title: "章节头图片",
            selector: ".te-chapter-head-img",
            note: "章节页顶部图片本体",
            accent: "#5c7fbf",
            hiddenInBlockEditor: true,
            properties: [{ label: "宽度", name: "width", value: "100%" }],
        },
        {
            id: "divider",
            title: "分割线/分割图",
            selector: "p.te-divider-line, .te-divider-image",
            note: "章节内分割线与分割图容器",
            accent: "#6a7c5b",
            properties: [
                {
                    label: "水平对齐方式",
                    name: "text-align",
                    value: "center",
                    options: TEXT_ALIGN_OPTIONS,
                },
                { label: "缩进", name: "text-indent", value: "0" },
                { label: "外边距", name: "margin", value: "1em 0" },
                { label: "内边距", name: "padding", value: "0" },
                { label: "行高", name: "line-height", value: "130%" },
            ],
        },
        {
            id: "divider-image",
            title: "分割图片",
            selector: ".te-divider-img",
            note: "孤立省略号替换成分割图时使用",
            accent: "#6a7c5b",
            hiddenInBlockEditor: true,
            properties: [
                { label: "宽度", name: "width", value: "200px" },
                { label: "最大宽度", name: "max-width", value: "100%" },
                { label: "边框", name: "border", value: "none" },
                { label: "垂直对齐", name: "vertical-align", value: "middle" },
            ],
        },
    ];
    let styleBlocks: StyleBlock[] = cloneStyleBlocks(STYLE_BLOCK_DEFAULTS);
    let activeStyleBlockId =
        STYLE_BLOCK_DEFAULTS.find((block) => !block.hiddenInBlockEditor)?.id ||
        "";

    const STYLE_TEMPLATE_BUILTIN_ID = "builtin";
    const STYLE_TEMPLATE_HEADER = `@charset "utf-8";

@import url("font.css");

/* TEpub template schema: 1 */
/* @tepub-asset-slot productionCardBg type="image" label="制作说明背景图" placement="manual" selector=".te-production-card" */
/* @tepub-asset-slot volumeHead type="image" label="卷头图" placement="volume-before-title" selector=".te-volume-head-image .te-volume-head-img" */
/* @tepub-asset-slot chapterHead type="image" label="章节头图" placement="chapter-before-title" selector=".te-chapter-head-image .te-chapter-head-img" */
/* @tepub-asset-slot dividerImage type="image" label="分割图" placement="replace-ellipsis" selector=".te-divider-image .te-divider-img" */
/* Standard classes: te-cover-wrap te-cover-image te-production-card te-production-title te-production-text te-production-note te-production-logo te-production-logo-img te-intro-page te-intro-title te-intro-heading te-volume-page te-volume-title te-volume-subtitle te-volume-head-image te-volume-head-img te-chapter-page te-chapter-title te-chapter-number te-chapter-name te-chapter-head-image te-chapter-head-img te-paragraph te-divider-line te-divider-image te-divider-img */`;

    function cloneStyleBlocks(blocks: StyleBlock[]) {
        return blocks.map((block) => ({
            ...block,
            properties: block.properties.map((prop) => ({
                ...prop,
                options: prop.options ? [...prop.options] : undefined,
            })),
        }));
    }

    function escapeRegExp(value: string) {
        return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function channelToHex(value: number) {
        return Math.max(0, Math.min(255, Math.round(value)))
            .toString(16)
            .padStart(2, "0");
    }

    function rgbToHex(r: number, g: number, b: number) {
        return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`;
    }

    function hexToRgb(hex: string) {
        const normalized = hex.trim().replace("#", "");
        if (/^[0-9a-f]{3}$/i.test(normalized)) {
            return {
                r: parseInt(normalized[0] + normalized[0], 16),
                g: parseInt(normalized[1] + normalized[1], 16),
                b: parseInt(normalized[2] + normalized[2], 16),
            };
        }
        if (/^[0-9a-f]{6}$/i.test(normalized)) {
            return {
                r: parseInt(normalized.slice(0, 2), 16),
                g: parseInt(normalized.slice(2, 4), 16),
                b: parseInt(normalized.slice(4, 6), 16),
            };
        }
        return { r: 0, g: 0, b: 0 };
    }

    function parseCssColorValue(value: string) {
        const raw = value.trim();
        if (!raw || raw.toLowerCase() === "transparent") {
            return { hex: "#00000000", swatch: "#000000" };
        }
        const hexMatch = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
        if (hexMatch) {
            const normalized =
                raw.length === 4
                    ? `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`
                    : raw.toUpperCase();
            const rgb = hexToRgb(normalized);
            return { hex: normalized, swatch: rgbToHex(rgb.r, rgb.g, rgb.b) };
        }
        const hexAlphaMatch = raw.match(/^#([0-9a-f]{8})$/i);
        if (hexAlphaMatch) {
            const normalized = raw.toUpperCase();
            return { hex: normalized, swatch: normalized.slice(0, 7) };
        }
        const rgbaMatch = raw.match(
            /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/i,
        );
        if (rgbaMatch) {
            const alpha =
                rgbaMatch[4] === undefined
                    ? 255
                    : Math.max(
                          0,
                          Math.min(255, Math.round(Number(rgbaMatch[4]) * 255)),
                      );
            const baseHex = rgbToHex(
                Number(rgbaMatch[1]),
                Number(rgbaMatch[2]),
                Number(rgbaMatch[3]),
            );
            return {
                hex:
                    alpha >= 255
                        ? baseHex
                        : `${baseHex}${channelToHex(alpha).toUpperCase()}`,
                swatch: baseHex,
            };
        }
        return { hex: "#000000", swatch: "#000000" };
    }

    function normalizeHexColorInput(value: string) {
        const raw = value.trim().toUpperCase();
        if (/^#([0-9A-F]{6}|[0-9A-F]{8})$/.test(raw)) {
            return raw;
        }
        if (/^#([0-9A-F]{3}|[0-9A-F]{4})$/.test(raw)) {
            const chars = raw.slice(1).split("");
            return `#${chars.map((item) => item + item).join("")}`;
        }
        return null;
    }

    function buildCssColorValue(hex: string) {
        const normalized = normalizeHexColorInput(hex);
        if (!normalized) return hex;
        if (normalized.length === 9) {
            const alphaHex = normalized.slice(7, 9);
            if (alphaHex === "00") return "transparent";
            if (alphaHex === "FF") return normalized.slice(0, 7);
            const { r, g, b } = hexToRgb(normalized.slice(0, 7));
            const alpha = parseInt(alphaHex, 16) / 255;
            return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")})`;
        }
        return normalized;
    }

    function updateToolbarColorValue(
        blockId: string,
        propName: string,
        value: string,
    ) {
        const normalized = normalizeHexColorInput(value);
        updateToolbarStyleValue(
            blockId,
            propName,
            normalized ? buildCssColorValue(normalized) : value,
        );
    }

    function buildStyleBlocksCss(blocks = styleBlocks) {
        return blocks
            .map((block) => {
                const declarations = block.properties
                    .filter((prop) => prop.value.trim())
                    .map((prop) => `    ${prop.name}: ${prop.value.trim()};`)
                    .join("\n");
                return declarations
                    ? `/* [tepub-block:${block.id}] ${block.title} */\n${block.selector} {\n${declarations}\n}`
                    : "";
            })
            .filter(Boolean)
            .join("\n\n");
    }

    function buildStyleTemplateCss(
        blocks = styleBlocks,
        extraCss = styleTemplateExtraCss,
    ) {
        const blockCss = buildStyleBlocksCss(blocks);
        const tail = extraCss.trim();
        return `${STYLE_TEMPLATE_HEADER}\n\n${blockCss}${tail ? `\n\n${tail}\n` : "\n"}`;
    }

    function getBuiltinStyleTemplateCss() {
        return buildStyleTemplateCss(
            cloneStyleBlocks(STYLE_BLOCK_DEFAULTS),
            "",
        );
    }

    function extractRuleDeclarations(css: string, selector: string) {
        const match = css.match(
            new RegExp(`${escapeRegExp(selector)}\\s*\\{([\\s\\S]*?)\\}`, "m"),
        );
        if (!match) return null;
        const declarations = new Map<string, string>();
        for (const declaration of match[1].matchAll(
            /([-\w]+)\s*:\s*([^;]+);/g,
        )) {
            declarations.set(declaration[1].trim(), declaration[2].trim());
        }
        return declarations;
    }

    function parseStyleTemplateCss(css: string) {
        const blocks = cloneStyleBlocks(STYLE_BLOCK_DEFAULTS).map((block) => {
            const declarations = extractRuleDeclarations(css, block.selector);
            if (!declarations) return block;
            return {
                ...block,
                properties: block.properties.map((prop) => ({
                    ...prop,
                    value: declarations.get(prop.name) ?? prop.value,
                })),
            };
        });

        let extraCss = css;
        extraCss = extraCss.replace(/@charset\s+"utf-8";\s*/i, "");
        extraCss = extraCss.replace(/@import\s+url\("font\.css"\);\s*/i, "");
        extraCss = extraCss.replace(
            /\/\*\s*TEpub template schema:\s*1\s*\*\/\s*/gi,
            "",
        );
        extraCss = extraCss.replace(
            /\/\*\s*@tepub-asset-slot[\s\S]*?\*\/\s*/gi,
            "",
        );
        extraCss = extraCss.replace(
            /\/\*\s*Standard classes:[\s\S]*?\*\/\s*/gi,
            "",
        );
        extraCss = extraCss.replace(
            /\/\*\s*\[tepub-block:[\s\S]*?\*\/\s*/gi,
            "",
        );
        for (const block of STYLE_BLOCK_DEFAULTS) {
            extraCss = extraCss.replace(
                new RegExp(
                    `${escapeRegExp(block.selector)}\\s*\\{[\\s\\S]*?\\}\\s*`,
                    "g",
                ),
                "",
            );
        }

        return {
            blocks,
            extraCss: extraCss.trim(),
        };
    }

    function applyResolvedStyleTemplateCss(mainCss: string) {
        const effectiveCss = mainCss.trim() || getBuiltinStyleTemplateCss();
        const { blocks, extraCss } = parseStyleTemplateCss(effectiveCss);
        styleBlocks = blocks;
        styleTemplateExtraCss = extraCss;
        epubMeta.styles = { ...epubMeta.styles, "main.css": effectiveCss };
        syncManagedFontAssets(blocks);
    }

    function captureStylePanelBaseline() {
        stylePanelBaselineCss =
            epubMeta.styles["main.css"] || getBuiltinStyleTemplateCss();
    }

    function collectUsedImportedFonts(blocks = styleBlocks) {
        const used = new Map<string, ImportedFontInfo>();
        for (const block of blocks) {
            for (const prop of block.properties) {
                if (prop.name !== "font-family") continue;
                const matched = importedFonts.find(
                    (font) => font.css_value === prop.value.trim(),
                );
                if (matched) {
                    used.set(matched.family, matched);
                }
            }
        }
        return [...used.values()];
    }

    function buildManagedFontCss(usedFonts: ImportedFontInfo[]) {
        if (!usedFonts.length) return "";
        return usedFonts
            .map((font) => {
                const ext =
                    font.file_name.split(".").pop()?.toLowerCase() || "ttf";
                const formatMap: Record<string, string> = {
                    ttf: "truetype",
                    otf: "opentype",
                    woff: "woff",
                    woff2: "woff2",
                };
                return `/* 外部导入字体：${font.family} */\n@font-face {\n    font-family: "${font.family}";\n    src: url("../Fonts/${font.file_name}") format("${formatMap[ext] || ext}");\n}`;
            })
            .join("\n\n");
    }

    function syncManagedFontAssets(blocks = styleBlocks) {
        const usedFonts = collectUsedImportedFonts(blocks);
        const managedAssets = usedFonts.map((font) => ({
            name: font.file_name,
            path: font.path,
            category: "fonts",
            role: `managed-font:${font.family}`,
        }));
        epubMeta.assets = [
            ...epubMeta.assets.filter(
                (asset) =>
                    !(
                        asset.category === "fonts" &&
                        asset.role?.startsWith("managed-font:")
                    ),
            ),
            ...managedAssets,
        ];
        epubMeta.styles = {
            ...epubMeta.styles,
            "font.css": buildManagedFontCss(usedFonts),
        };
    }

    function syncToolbarStyleToEpubMeta() {
        epubMeta.styles = {
            ...epubMeta.styles,
            "main.css": buildStyleTemplateCss(),
        };
        syncManagedFontAssets();
    }

    function updateToolbarStyleBlock(
        blockIndex: number,
        propIndex: number,
        value: string,
    ) {
        if (blockIndex < 0 || propIndex < 0) return;
        styleBlocks = styleBlocks.map((block, i) => {
            if (i !== blockIndex) return block;
            return {
                ...block,
                properties: block.properties.map((prop, j) =>
                    j === propIndex ? { ...prop, value } : prop,
                ),
            };
        });
        syncToolbarStyleToEpubMeta();
    }

    function updateToolbarStyleValue(
        blockId: string,
        propName: string,
        value: string,
    ) {
        const blockIndex = styleBlocks.findIndex((item) => item.id === blockId);
        const propIndex =
            styleBlocks
                .find((item) => item.id === blockId)
                ?.properties.findIndex((item) => item.name === propName) ?? -1;
        updateToolbarStyleBlock(blockIndex, propIndex, value);
    }

    function resetToolbarStyleBlocks() {
        applyResolvedStyleTemplateCss(stylePanelBaselineCss);
        styleSourceDraft = stylePanelBaselineCss;
    }

    function getVolumeCollapseKey(
        node: Pick<TocNode, "line_number" | "title">,
    ) {
        return `${node.line_number}:${node.title}`;
    }

    function toggleVolumeNode(node: TocNode) {
        node.expanded = !node.expanded;
        const key = getVolumeCollapseKey(node);

        if (node.expanded) {
            userCollapsedVolumeKeys.delete(key);
        } else {
            userCollapsedVolumeKeys.add(key);
        }

        userCollapsedVolumeKeys = new Set(userCollapsedVolumeKeys);
        // 浅拷贝每个节点：expanded 为原地修改，穿 runes 组件 prop 时
        // keyed each 依赖 item 引用变化才会更新（引用相等陷阱）
        tocTree = tocTree.map((n) => ({ ...n }));
    }

    function toggleAllVolumes() {
        const anyExpanded = tocTree.some(
            (n) => n.type === "Volume" && n.expanded,
        );
        const targetState = !anyExpanded;
        tocTree.forEach((n) => {
            if (n.type !== "Volume") return;
            n.expanded = targetState;
            const key = getVolumeCollapseKey(n);
            if (targetState) {
                userCollapsedVolumeKeys.delete(key);
            } else {
                userCollapsedVolumeKeys.add(key);
            }
        });
        userCollapsedVolumeKeys = new Set(userCollapsedVolumeKeys);
        tocTree = tocTree.map((n) => ({ ...n }));
    }

    // 目录查找状态：匹配列表 + 当前索引，支持 find-next / find-prev
    let tocSearchMatches: TocNode[] = [];
    let tocSearchIndex = -1;
    let lastTocSearchKey = "";

    function buildTocTestFn(
        query: string,
        searchMode: string,
    ): ((title: string) => boolean) | null {
        if (searchMode === "regex") {
            try {
                const regex = new RegExp(query, "i");
                return (t) => regex.test(t);
            } catch {
                return null;
            }
        } else if (searchMode === "extended") {
            const literal = query
                .replace(/\\n/g, "\n")
                .replace(/\\t/g, "\t")
                .replace(/\\r/g, "\r");
            const lower = literal.toLowerCase();
            return (t) => t.toLowerCase().includes(lower);
        } else {
            const lower = query.toLowerCase();
            return (t) => t.toLowerCase().includes(lower);
        }
    }

    function findAllTocMatches(query: string, searchMode: string): TocNode[] {
        const testFn = buildTocTestFn(query, searchMode);
        if (!testFn) return [];
        const matches: TocNode[] = [];
        for (const vol of tocTree) {
            if (testFn(vol.title)) matches.push(vol);
            if (vol.children) {
                for (const ch of vol.children) {
                    if (testFn(ch.title)) matches.push(ch);
                }
            }
        }
        return matches;
    }

    function navigateToTocMatch(match: TocNode) {
        // 如果是子节点，确保父卷已展开
        const parentVol = tocTree.find((v) =>
            v.children?.some((c) => c.id === match.id),
        );
        if (parentVol && !parentVol.expanded) {
            parentVol.expanded = true;
            userCollapsedVolumeKeys.delete(getVolumeCollapseKey(parentVol));
            tocTree = tocTree.map((n) => ({ ...n }));
        }
        if (editorComponent) {
            console.log(
                "[PAGE] navigateToTocMatch scrolling to line " +
                    match.line_number +
                    " title=" +
                    match.title,
            );
            editorComponent.scrollToLine(match.line_number);
            activeChapterId = match.id;
        }
    }

    function handleTocSearch(
        query: string,
        actionType: string,
        searchMode: string,
    ) {
        console.log(
            "[PAGE] handleTocSearch query=" +
                JSON.stringify(query) +
                " type=" +
                actionType +
                " mode=" +
                searchMode +
                " tocTreeLen=" +
                tocTree.length,
        );
        if (!query) return;

        const searchKey = query + ":::" + searchMode;
        const isNewSearch = searchKey !== lastTocSearchKey;

        if (isNewSearch) {
            tocSearchMatches = findAllTocMatches(query, searchMode);
            tocSearchIndex = tocSearchMatches.length > 0 ? 0 : -1;
            lastTocSearchKey = searchKey;
            console.log(
                "[PAGE] new search: " + tocSearchMatches.length + " matches",
            );
        } else if (actionType === "find-next") {
            if (tocSearchMatches.length > 0) {
                tocSearchIndex = (tocSearchIndex + 1) % tocSearchMatches.length;
            }
        } else if (actionType === "find-prev") {
            if (tocSearchMatches.length > 0) {
                tocSearchIndex =
                    (tocSearchIndex - 1 + tocSearchMatches.length) %
                    tocSearchMatches.length;
            }
        }

        if (tocSearchIndex >= 0 && tocSearchIndex < tocSearchMatches.length) {
            navigateToTocMatch(tocSearchMatches[tocSearchIndex]);
            platform.emit("search-status", {
                count: tocSearchMatches.length,
                current: tocSearchIndex + 1,
            });
        } else {
            platform.emit("search-status", { count: 0 });
        }
    }

    function getProofTocNodes(): ProofTocNode[] {
        return flatToc.map((node) => ({
            id: node.id,
            title: node.title,
            line: node.line,
            type: node.type,
            parentId: node.parentId,
            level: node.level,
        }));
    }

    function getProofTitleOptions(): ProofTitleRewriteOptions {
        return {
            scope: proofTitleScope,
            regex: proofTitleRegex,
            volumeNumberStyle: proofVolumeNumberStyle,
            chapterNumberStyle: proofChapterNumberStyle,
            perVolume: proofPerVolume,
        };
    }

    let visibleProofPreviewRows: ProofTitlePreviewRow[] = [];
    let proofCheckMessage = "";

    $: {
        fileContent;
        flatToc;
        proofTitleScope;
        proofTitleRegex;
        proofVolumeNumberStyle;
        proofChapterNumberStyle;
        proofPerVolume;
        try {
            proofPreviewRows = buildTitleRewritePreview(
                fileContent,
                getProofTocNodes(),
                getProofTitleOptions(),
            );
            const summary = buildProofPreviewSummary(proofPreviewRows);
            proofPreviewMessage =
                proofActiveTab === "toc" && summary.total > 0
                    ? proofTitleScope === "numbers-only"
                        ? t("数字转换预览 {total} 项，预计修改 {changed} 项", {
                              total: summary.total,
                              changed: summary.changed,
                          })
                        : t("目录预览 {total} 项，预计修改 {changed} 项", {
                              total: summary.total,
                              changed: summary.changed,
                          })
                    : proofTitleScope === "regex" && proofTitleRegex.trim()
                      ? t("没有匹配到可重排标题")
                      : proofActiveTab === "builtin"
                        ? builtinRegexMessage
                        : proofActiveTab === "ai"
                          ? t("智能校对 {count} 条建议", {
                                count: aiProofingRows.length,
                            })
                          : proofActiveTab === "check"
                            ? proofCheckMessage
                            : t("没有可预览的标题");
        } catch (e: any) {
            proofPreviewRows = [];
            proofPreviewMessage = t("预览失败: {error}", {
                error: e?.message || e,
            });
        }
    }

    $: visibleProofPreviewRows = proofPreviewRows.filter(
        (row) =>
            row.kind === "volume" ||
            !proofCollapsedVolumeKeys.has(row.volumeKey),
    );

    $: proofCheckMessage = t(
        "断序 {sequence} 项，标题 {title} 项，字数 {words} 项",
        {
            sequence: sequenceErrors.length,
            title: titleErrors.length,
            words: wordCountErrors.length,
        },
    );

    $: {
        fileContent;
        flatToc;
        proofBuiltinRule;
        try {
            proofRegexPreviewRows = buildBuiltinRegexPreview(
                fileContent,
                proofBuiltinRule,
                getProofTocNodes(),
            );
            proofRegexSelectedIds = new Set();
            builtinRegexMessage =
                proofRegexPreviewRows.length > 0
                    ? t("匹配 {count} 项，默认全不选", {
                          count: proofRegexPreviewRows.length,
                      })
                    : t("没有匹配项");
        } catch (e: any) {
            proofRegexPreviewRows = [];
            proofRegexSelectedIds = new Set();
            builtinRegexMessage = t("预览失败: {error}", {
                error: e?.message || e,
            });
        }
    }

    async function applyProofResult(result: ProofTransformResult) {
        proofMessage = t(result.message);
        if (!fileContent) {
            proofMessage = t("请先打开文本文件");
            return;
        }
        if (result.changedCount <= 0 || result.text === fileContent) {
            return;
        }

        editorComponent?.replaceAllContent(result.text);
        fileContent = result.text;
        isModified = true;
        allMatches = [];
        currentMatchIndex = -1;
        clearTimeout(autoRefreshTimer);
        await tick();
        await scanToc(result.text);
        await updateMd5(result.text);
        saveStateToCache(
            filePath
                ? flatToc.find((node) => node.id === activeChapterId)?.line || 1
                : 1,
        );
    }

    async function applyProofTitleRewrite() {
        const result = applyTitleRewrite(
            fileContent,
            getProofTocNodes(),
            getProofTitleOptions(),
        );
        await applyProofResult(result);
    }

    function toggleProofVolumeCollapse(volumeKey: string) {
        const next = new Set(proofCollapsedVolumeKeys);
        if (next.has(volumeKey)) {
            next.delete(volumeKey);
        } else {
            next.add(volumeKey);
        }
        proofCollapsedVolumeKeys = next;
    }

    function jumpToProofTitleRow(row: ProofTitlePreviewRow) {
        editorComponent?.scrollToLine(row.line, true);
        proofMessage = t("已定位到原标题位置");
    }

    function toggleProofRegexRow(rowId: string, checked: boolean) {
        const next = new Set(proofRegexSelectedIds);
        if (checked) {
            next.add(rowId);
        } else {
            next.delete(rowId);
        }
        proofRegexSelectedIds = next;
    }

    function setAllProofRegexRows(checked: boolean) {
        proofRegexSelectedIds = checked
            ? new Set(proofRegexPreviewRows.map((row) => row.id))
            : new Set();
    }

    function jumpToProofRegexRow(row: ProofRegexPreviewRow) {
        editorComponent?.scrollToLine(row.lineStart, true);
        proofMessage =
            row.lineEnd !== row.lineStart
                ? t("已定位到匹配范围 {start}-{end} 行", {
                      start: row.lineStart,
                      end: row.lineEnd,
                  })
                : t("已定位到匹配位置");
    }

    async function applySelectedBuiltinRegex() {
        const result = applyBuiltinRegexPreview(
            fileContent,
            proofRegexPreviewRows,
            proofRegexSelectedIds,
        );
        await applyProofResult(result);
    }

    async function applyAllBuiltinRegex() {
        const result = applyBuiltinRegexPreview(
            fileContent,
            proofRegexPreviewRows,
            proofRegexPreviewRows.map((row) => row.id),
        );
        await applyProofResult(result);
    }

    async function runProofFullConvert() {
        proofMessage = t("正在转换繁简，请稍候...");
        const result = await convertChineseText(
            fileContent,
            proofConvertDirection,
        );
        await applyProofResult(result);
    }

    async function loadSharedLibrarySettings() {
        try {
            libraryData = await platform.invoke<LibraryData>("load_library");
            const appSettings = saveGlobalAppSettings(
                loadGlobalAppSettings(libraryData?.config || {}),
            );
            aiProofingConfig = normalizeAiProofingConfig(
                appSettings.aiProofing,
            );
            aiProviders = appSettings.aiProviders
                .filter((provider) => provider.kind !== "image")
                .map((provider, index) => normalizeAiProvider(provider, index));
            txtAiProofingConfig = {
                ...DEFAULT_TXT_AI_PROOFING,
                ...appSettings.txtAiProofing,
            };
            if (
                !txtAiProofingConfig.providerId ||
                !findAiProvider(txtAiProofingConfig.providerId)
            ) {
                txtAiProofingConfig.providerId = aiProviders[0]?.id || "";
            }
            if (
                !txtAiProofingConfig.approvalProviderId ||
                !findAiProvider(txtAiProofingConfig.approvalProviderId)
            ) {
                txtAiProofingConfig.approvalProviderId =
                    txtAiProofingConfig.providerId;
            }
            aiProviderDraftId =
                txtAiProofingConfig.providerId || aiProviders[0]?.id || "";
            aiProofingConfig = providerToProofingConfig(
                findAiProvider(txtAiProofingConfig.providerId),
                aiProofingConfig,
            );
            const action = appSettings.txtEditorCloseAction;
            if (action === "exit" || action === "library") {
                txtEditorCloseAction = action;
            }
        } catch (error) {
            console.warn("读取书库设置失败:", error);
            aiProofingConfig = normalizeAiProofingConfig(undefined);
            aiProviders = normalizeAiProviders(undefined, aiProofingConfig);
            txtAiProofingConfig = {
                providerId: aiProviders[0]?.id || "",
                approvalProviderId: aiProviders[0]?.id || "",
            };
            aiProviderDraftId = txtAiProofingConfig.providerId;
        }
    }

    async function saveSharedAiProofingSettings() {
        aiProofingConfig = normalizeAiProofingConfig(aiProofingConfig);
        aiProviders = aiProviders.map(normalizeAiProvider);
        if (
            !txtAiProofingConfig.providerId ||
            !findAiProvider(txtAiProofingConfig.providerId)
        ) {
            txtAiProofingConfig.providerId = aiProviders[0]?.id || "";
        }
        if (
            !txtAiProofingConfig.approvalProviderId ||
            !findAiProvider(txtAiProofingConfig.approvalProviderId)
        ) {
            txtAiProofingConfig.approvalProviderId =
                txtAiProofingConfig.providerId;
        }
        const provider = findAiProvider(txtAiProofingConfig.providerId);
        if (provider) {
            aiProofingConfig = providerToProofingConfig(
                provider,
                aiProofingConfig,
            );
        }
        aiSettingsMessage = t("正在保存...");
        try {
            const currentGlobalSettings = loadGlobalAppSettings(
                libraryData?.config || {},
            );
            const imageProviders = currentGlobalSettings.aiProviders.filter(
                (provider) => provider.kind === "image",
            );
            saveGlobalAppSettings({
                ...currentGlobalSettings,
                aiProofing: aiProofingConfig,
                aiProviders: [
                    ...aiProviders.map((provider) => ({
                        ...provider,
                        kind: "text" as const,
                    })),
                    ...imageProviders,
                ],
                txtAiProofing: txtAiProofingConfig,
            });
            aiSettingsMessage = t("已保存，工具箱设置与 TXT 编辑器设置已同步");
        } catch (error) {
            console.error("保存智能校对设置失败:", error);
            aiSettingsMessage = t("保存失败：{error}", { error });
        }
    }

    function openSettingsApiTab() {
        settingsActiveTab = "api";
        aiSettingsMessage = "";
        apiEditorOpen = false;
        apiEditorDraft = null;
        loadSharedLibrarySettings();
    }

    function openSettingsAiTab() {
        settingsActiveTab = "ai";
        aiSettingsMessage = "";
        loadSharedLibrarySettings();
    }

    function selectedTxtAiProvider() {
        return findAiProvider(aiProviderDraftId);
    }

    function updateSelectedTxtAiProvider(
        field: keyof AiProviderConfig,
        value: string | number,
    ) {
        if (!apiEditorDraft) return;
        apiEditorDraft = normalizeAiProvider(
            { ...apiEditorDraft, [field]: value },
            0,
        );
    }

    function addTxtAiProvider() {
        apiEditorMode = "new";
        aiProviderDraftId = "";
        apiEditorDraft = createBlankAiProvider({ name: "" });
        aiSettingsMessage = "";
        apiEditorOpen = true;
    }

    function editTxtAiProvider(provider: AiProviderConfig) {
        apiEditorMode = "edit";
        aiProviderDraftId = provider.id;
        apiEditorDraft = { ...provider };
        aiSettingsMessage = "";
        apiEditorOpen = true;
    }

    function cancelTxtAiProviderEditor() {
        apiEditorOpen = false;
        apiEditorDraft = null;
        aiSettingsMessage = "";
    }

    function saveTxtAiProviderEditor() {
        if (!apiEditorDraft) return;
        const provider = normalizeAiProvider({
            ...apiEditorDraft,
            id:
                apiEditorMode === "edit"
                    ? aiProviderDraftId
                    : apiEditorDraft.id,
            name: apiEditorDraft.name.trim() || "文字 API",
            baseUrl: apiEditorDraft.baseUrl.trim(),
            model: apiEditorDraft.model.trim(),
        });
        if (
            !provider.name.trim() ||
            !provider.baseUrl.trim() ||
            !provider.model.trim()
        ) {
            aiSettingsMessage = t("请填写名称、API 地址和模型。");
            return;
        }
        if (apiEditorMode === "edit") {
            aiProviders = aiProviders.map((item) =>
                item.id === aiProviderDraftId ? provider : item,
            );
        } else {
            aiProviders = [...aiProviders, provider];
        }
        aiProviderDraftId = provider.id;
        if (!txtAiProofingConfig.providerId)
            txtAiProofingConfig.providerId = provider.id;
        if (!txtAiProofingConfig.approvalProviderId)
            txtAiProofingConfig.approvalProviderId = provider.id;
        if (txtAiProofingConfig.providerId === provider.id) {
            aiProofingConfig = providerToProofingConfig(
                provider,
                aiProofingConfig,
            );
        }
        apiEditorOpen = false;
        apiEditorDraft = null;
        aiSettingsMessage = t("API 配置已保存，点击完成后写入设置。");
    }

    async function removeTxtAiProvider(providerId: string) {
        const wasEditing = apiEditorOpen && aiProviderDraftId === providerId;
        aiProviders = aiProviders.filter(
            (provider) => provider.id !== providerId,
        );
        const fallbackId = aiProviders[0]?.id || "";
        if (txtAiProofingConfig.providerId === providerId)
            txtAiProofingConfig.providerId = fallbackId;
        if (txtAiProofingConfig.approvalProviderId === providerId)
            txtAiProofingConfig.approvalProviderId =
                txtAiProofingConfig.providerId || fallbackId;
        aiProviderDraftId = fallbackId;
        if (wasEditing) {
            cancelTxtAiProviderEditor();
        }
        aiSettingsMessage = t("API 配置已删除，点击完成后写入设置。");
    }

    async function openSettingsHistoryTab() {
        settingsActiveTab = "history";
        if (!filePath || filePath === "请打开一本小说...") {
            historyList = [];
            return;
        }
        historyList = await platform.invoke("get_history_list", {
            originalPath: filePath,
        });
    }

    async function loadProofLogs(selectFirst = false) {
        proofLogMessage = t("正在读取校对日志...");
        try {
            proofLogList = await platform.invoke<ProofLogInfo[]>(
                "list_ai_proofing_logs",
            );
            proofLogMessage = proofLogList.length ? "" : t("暂无校对日志");
            if (selectFirst && proofLogList.length > 0) {
                await openProofLog(proofLogList[0]);
            }
        } catch (error) {
            console.error("读取校对日志失败:", error);
            proofLogList = [];
            selectedProofLogPath = "";
            selectedProofLogContent = "";
            proofLogMessage = t("读取校对日志失败：{error}", { error });
        }
    }

    async function openSettingsProofLogsTab() {
        settingsActiveTab = "proofLogs";
        await loadProofLogs(!selectedProofLogPath);
    }

    async function openProofLog(log: ProofLogInfo) {
        selectedProofLogPath = log.path;
        proofLogMessage = t("正在打开日志...");
        try {
            selectedProofLogContent = await platform.invoke<string>(
                "read_ai_proofing_log",
                { path: log.path },
            );
            proofLogMessage = "";
        } catch (error) {
            console.error("打开校对日志失败:", error);
            selectedProofLogContent = "";
            proofLogMessage = t("打开日志失败：{error}", { error });
        }
    }

    async function loadImportedFonts() {
        try {
            importedFonts =
                await platform.invoke<ImportedFontInfo[]>("list_library_fonts");
            syncManagedFontAssets();
            epubMeta = { ...epubMeta };
        } catch (error) {
            console.error("加载外部字体失败:", error);
            importedFonts = [];
            fontSettingsMessage = t("读取字体目录失败");
        }
    }

    async function openSettingsFontsTab() {
        settingsActiveTab = "fonts";
        fontSettingsMessage = "";
        await loadImportedFonts();
    }

    async function loadStyleTemplates() {
        try {
            styleTemplates = await platform.invoke<StyleTemplateInfo[]>(
                "list_style_templates",
            );
        } catch (error) {
            console.error("加载样式模板失败:", error);
            styleTemplates = [
                {
                    id: STYLE_TEMPLATE_BUILTIN_ID,
                    name: "内置模板",
                    file_name: "builtin.css",
                    path: "",
                    is_builtin: true,
                },
            ];
            styleSettingsMessage = t("读取样式模板失败");
        }
    }

    async function readStyleTemplateCss(templateId: string) {
        const template = await platform.invoke<StyleTemplateContent>(
            "read_style_template",
            { id: templateId },
        );
        return (
            template.main_css.trim() ||
            (templateId === STYLE_TEMPLATE_BUILTIN_ID
                ? getBuiltinStyleTemplateCss()
                : "")
        );
    }

    async function applySelectedStyleTemplate(
        templateId = appSettings.selectedStyleTemplateId ||
            STYLE_TEMPLATE_BUILTIN_ID,
    ) {
        currentStyleTemplateId = templateId;
        const selectedTemplate = styleTemplates.find(
            (item) => item.id === templateId,
        );
        currentStyleTemplateName = selectedTemplate?.name || "当前模板";
        selectedStyleTemplateCss = await readStyleTemplateCss(templateId);
        applyResolvedStyleTemplateCss(selectedStyleTemplateCss);
        styleSourceDraft = epubMeta.styles["main.css"];
    }

    async function openSettingsStylesTab() {
        settingsActiveTab = "styles";
        styleSettingsMessage = "";
        await loadStyleTemplates();
        applyResolvedStyleTemplateCss(
            epubMeta.styles["main.css"] ||
                selectedStyleTemplateCss ||
                getBuiltinStyleTemplateCss(),
        );
        styleSourceDraft = epubMeta.styles["main.css"];
        captureStylePanelBaseline();
    }

    function toggleStyleSourceEditor() {
        if (showStyleSourceEditor) {
            applyResolvedStyleTemplateCss(styleSourceDraft);
            showStyleSourceEditor = false;
        } else {
            syncToolbarStyleToEpubMeta();
            styleSourceDraft = epubMeta.styles["main.css"];
            showStyleSourceEditor = true;
        }
    }

    function handleStyleSourceInput(value: string) {
        styleSourceDraft = value;
        epubMeta.styles = { ...epubMeta.styles, "main.css": value };
    }

    function selectStyleTemplate(template: StyleTemplateInfo) {
        appSettings.selectedStyleTemplateId = template.id;
        currentStyleTemplateName = template.name;
    }

    async function importExternalFont() {
        if (isImportingFont) return;
        let selection: string | string[] | null = null;
        try {
            selection = await platform.openDialog({
                multiple: false,
                filters: [
                    {
                        name: "Font",
                        extensions: ["ttf", "otf", "woff", "woff2"],
                    },
                ],
            });
        } catch (e) {
            // web 端无原生文件选择器（openDialog 抛 PlatformUnsupportedError），
            // 桌面端选择器异常也在此兜底提示。
            fontSettingsMessage = t("打开文件选择器失败：{error}", {
                error: e,
            });
            return;
        }
        if (!selection) return;

        isImportingFont = true;
        fontSettingsMessage = t("正在导入字体...");
        try {
            const imported = await platform.invoke<ImportedFontInfo>(
                "import_library_font",
                {
                    path: extractPickedPath(selection as string | string[]),
                },
            );
            await loadImportedFonts();
            syncManagedFontAssets();
            epubMeta = { ...epubMeta };
            fontSettingsMessage = t("已导入字体：{name}", {
                name: imported.family,
            });
        } catch (error) {
            console.error("导入字体失败:", error);
            fontSettingsMessage = t("导入失败：{error}", { error });
        } finally {
            isImportingFont = false;
        }
    }

    async function renameImportedFont(font: ImportedFontInfo) {
        const nextFamily = window
            .prompt(t("输入新的字体显示名"), font.family)
            ?.trim();
        if (!nextFamily || nextFamily === font.family) return;

        renamingFontFileName = font.file_name;
        fontSettingsMessage = t("正在重命名字体...");
        try {
            await platform.invoke<ImportedFontInfo>("rename_library_font", {
                fileName: font.file_name,
                family: nextFamily,
            });
            await loadImportedFonts();
            syncManagedFontAssets();
            epubMeta = { ...epubMeta };
            fontSettingsMessage = t("已重命名为：{name}", {
                name: nextFamily,
            });
        } catch (error) {
            console.error("重命名字体失败:", error);
            fontSettingsMessage = t("重命名失败：{error}", { error });
        } finally {
            renamingFontFileName = "";
        }
    }

    async function deleteImportedFont(font: ImportedFontInfo) {
        const confirmed = await platform.ask(
            t("确定删除字体“{name}”吗？", { name: font.family }),
            {
                title: t("删除字体"),
                kind: "warning",
            },
        );
        if (!confirmed) return;

        deletingFontFileName = font.file_name;
        fontSettingsMessage = t("正在删除字体...");
        try {
            await platform.invoke("delete_library_font", {
                fileName: font.file_name,
            });
            await loadImportedFonts();
            syncManagedFontAssets();
            epubMeta = { ...epubMeta };
            fontSettingsMessage = t("已删除字体：{name}", {
                name: font.family,
            });
        } catch (error) {
            console.error("删除字体失败:", error);
            fontSettingsMessage = t("删除失败：{error}", { error });
        } finally {
            deletingFontFileName = "";
        }
    }

    async function importStyleTemplateFile() {
        if (isImportingStyleTemplate) return;
        let selection: string | string[] | null = null;
        try {
            selection = await platform.openDialog({
                multiple: false,
                filters: [{ name: "CSS", extensions: ["css"] }],
            });
        } catch (e) {
            // web 端无原生文件选择器（openDialog 抛 PlatformUnsupportedError），
            // 桌面端选择器异常也在此兜底提示。
            styleSettingsMessage = t("打开文件选择器失败：{error}", {
                error: e,
            });
            return;
        }
        if (!selection) return;

        isImportingStyleTemplate = true;
        styleSettingsMessage = t("正在导入样式模板...");
        try {
            const imported = await platform.invoke<StyleTemplateInfo>(
                "import_style_template",
                {
                    path: extractPickedPath(selection as string | string[]),
                },
            );
            await loadStyleTemplates();
            appSettings.selectedStyleTemplateId = imported.id;
            styleSettingsMessage = t("已导入模板：{name}", {
                name: imported.name,
            });
        } catch (error) {
            console.error("导入样式模板失败:", error);
            styleSettingsMessage = t("导入失败：{error}", { error });
        } finally {
            isImportingStyleTemplate = false;
        }
    }

    async function saveCurrentStyleTemplate() {
        if (isSavingStyleTemplate) return;
        isSavingStyleTemplate = true;
        styleSettingsMessage = t("正在保存当前模板...");
        try {
            if (showStyleSourceEditor) {
                applyResolvedStyleTemplateCss(styleSourceDraft);
            } else {
                syncToolbarStyleToEpubMeta();
            }
            const targetId =
                appSettings.selectedStyleTemplateId ||
                STYLE_TEMPLATE_BUILTIN_ID;
            await platform.invoke<StyleTemplateInfo>("save_style_template", {
                id: targetId,
                mainCss: epubMeta.styles["main.css"],
            });
            await loadStyleTemplates();
            await applySelectedStyleTemplate(targetId);
            captureStylePanelBaseline();
            const savedTemplate = styleTemplates.find(
                (template) => template.id === targetId,
            );
            styleSettingsMessage = t("已保存到模板：{name}", {
                name: savedTemplate?.is_builtin
                    ? t(savedTemplate.name)
                    : savedTemplate?.name || t(currentStyleTemplateName),
            });
        } catch (error) {
            console.error("保存样式模板失败:", error);
            styleSettingsMessage = t("保存失败：{error}", { error });
        } finally {
            isSavingStyleTemplate = false;
        }
    }

    async function restoreBuiltinStyleTemplateToDefault() {
        styleSettingsMessage = t("正在恢复内置模板...");
        try {
            await platform.invoke("restore_builtin_style_template");
            await loadStyleTemplates();
            if (
                (appSettings.selectedStyleTemplateId ||
                    STYLE_TEMPLATE_BUILTIN_ID) === STYLE_TEMPLATE_BUILTIN_ID
            ) {
                await applySelectedStyleTemplate(STYLE_TEMPLATE_BUILTIN_ID);
                captureStylePanelBaseline();
            }
            styleSettingsMessage = t("内置模板已恢复默认样式");
        } catch (error) {
            console.error("恢复内置模板失败:", error);
            styleSettingsMessage = t("恢复失败：{error}", { error });
        }
    }

    async function saveEditorSettings() {
        try {
            const vols = appSettings.customRegexRules
                .filter((r) => r.level === 1)
                .map((r) => `(${r.pattern})`);
            const chaps = appSettings.customRegexRules
                .filter((r) => r.level >= 2)
                .map((r) => `(${r.pattern})`);
            appSettings.volRegex = vols.length > 0 ? vols.join("|") : "^$";
            appSettings.chapRegex = chaps.length > 0 ? chaps.join("|") : "^$";
        } catch (e) {}

        if (!appSettings.selectedStyleTemplateId) {
            appSettings.selectedStyleTemplateId = STYLE_TEMPLATE_BUILTIN_ID;
        }
        localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify(appSettings));
        if (settingsActiveTab === "ai" || settingsActiveTab === "api") {
            await saveSharedAiProofingSettings();
        }
        await applySelectedStyleTemplate(appSettings.selectedStyleTemplateId);
        showSettingsPanel = false;
        scanToc();
    }

    async function runProofConvertPreview() {
        proofMessage = t("正在查找可转换内容...");
        const scriptProfile = getChineseScriptProfile(fileContent);
        proofConvertPreviewRows = await buildChineseConvertPreview(
            fileContent,
            proofConvertDirection,
        );
        proofConvertSelectedIds = new Set();
        if (
            proofConvertPreviewRows.length === 0 &&
            scriptProfile.dominant === "simplified" &&
            proofConvertDirection === "simplified-to-traditional"
        ) {
            proofMessage = t(
                "检测到主体为简体，已跳过简体转繁体查找，避免误扫整本",
            );
        } else if (
            proofConvertPreviewRows.length === 0 &&
            scriptProfile.dominant === "traditional" &&
            proofConvertDirection === "traditional-to-simplified"
        ) {
            proofMessage = t(
                "检测到主体为繁体，已跳过繁体转简体查找，避免误扫整本",
            );
        } else {
            proofMessage =
                proofConvertPreviewRows.length > 0
                    ? t("找到 {count} 处可转换内容，默认全不选", {
                          count: proofConvertPreviewRows.length,
                      })
                    : t("没有找到可转换内容");
        }
    }

    function toggleProofConvertRow(rowId: string, checked: boolean) {
        const next = new Set(proofConvertSelectedIds);
        if (checked) {
            next.add(rowId);
        } else {
            next.delete(rowId);
        }
        proofConvertSelectedIds = next;
    }

    function setAllProofConvertRows(checked: boolean) {
        proofConvertSelectedIds = checked
            ? new Set(proofConvertPreviewRows.map((row) => row.id))
            : new Set();
    }

    async function applySelectedConvertRows() {
        const result = applyChineseConvertPreview(
            fileContent,
            proofConvertPreviewRows,
            proofConvertSelectedIds,
        );
        await applyProofResult(result);
        proofConvertPreviewRows = [];
        proofConvertSelectedIds = new Set();
    }

    async function applyAllConvertRows() {
        const result = applyChineseConvertPreview(
            fileContent,
            proofConvertPreviewRows,
            proofConvertPreviewRows.map((row) => row.id),
        );
        await applyProofResult(result);
        proofConvertPreviewRows = [];
        proofConvertSelectedIds = new Set();
    }

    function jumpToProofConvertRow(row: ProofConvertPreviewRow) {
        editorComponent?.selectMatch(row.lineStart, row.startChar, row.endChar);
        proofMessage = t("已定位到可转换内容");
    }

    function buildLineOffsets(text: string) {
        const offsets: number[] = [];
        let cursor = 0;
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
            offsets.push(cursor);
            cursor += lines[i].length + (i < lines.length - 1 ? 1 : 0);
        }
        return offsets;
    }

    function offsetToLineChar(offsets: number[], offset: number) {
        let low = 0;
        let high = offsets.length - 1;
        while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            if (offsets[mid] <= offset) low = mid + 1;
            else high = mid - 1;
        }
        const lineIndex = Math.max(0, high);
        return { line: lineIndex + 1, char: offset - offsets[lineIndex] };
    }

    function getChapterRanges(): AiProofingChapterRange[] {
        const lines = fileContent.split("\n");
        const offsets = buildLineOffsets(fileContent);
        const chapters = flatToc
            .filter((node) => node.type === "Chapter")
            .sort((a, b) => a.line - b.line);
        if (chapters.length === 0) {
            return [
                {
                    id: "full-text",
                    title: t("全文"),
                    startLine: 1,
                    endLine: lines.length,
                    startOffset: 0,
                    text: fileContent,
                },
            ];
        }
        return chapters.map((node, index) => {
            const next = chapters[index + 1];
            const startLine = Math.max(1, node.line);
            const endLine = next
                ? Math.max(startLine, next.line - 1)
                : lines.length;
            const startOffset = offsets[startLine - 1] ?? 0;
            const endOffset =
                endLine >= lines.length
                    ? fileContent.length
                    : offsets[endLine] - 1;
            return {
                id: node.id,
                title: node.title,
                parentId: node.parentId,
                startLine,
                endLine,
                startOffset,
                text: fileContent.slice(startOffset, endOffset),
            };
        });
    }

    function getEditorCursorLineNumber() {
        return editorComponent?.getCursorLine?.()?.number || null;
    }

    function findChapterRangeAtLine(
        chapters: AiProofingChapterRange[],
        lineNumber: number | null,
    ) {
        if (!lineNumber) return chapters[0] || null;
        return (
            chapters.find(
                (chapter) =>
                    lineNumber >= chapter.startLine &&
                    lineNumber <= chapter.endLine,
            ) ||
            chapters[0] ||
            null
        );
    }

    function currentProofingChapters(
        scope: AiProofingScope,
        cursorLine: number | null,
    ) {
        const chapters = getChapterRanges();
        if (scope === "current") {
            const current = findChapterRangeAtLine(chapters, cursorLine);
            return current ? [current] : chapters.slice(0, 1);
        }
        if (scope === "volume") {
            const current = findChapterRangeAtLine(chapters, cursorLine);
            if (!current) return chapters.slice(0, 1);
            if (!current.parentId) return [current];
            const volumeChapters = chapters.filter(
                (chapter) => chapter.parentId === current.parentId,
            );
            return volumeChapters.length > 0 ? volumeChapters : [current];
        }
        return chapters;
    }

    $: hasProofVolumeScope = flatToc.some(
        (node) => node.type === "Chapter" && Boolean(node.parentId),
    );
    $: if (!hasProofVolumeScope && aiProofingScope === "volume") {
        aiProofingScope = "current";
    }

    function appendAiProofingLog(message: string) {
        const time = formatTimeLocalized();
        aiProofingLogs = [...aiProofingLogs, `[${time}] ${message}`];
    }

    function isAiFullChapterRemoval(suggestion: AiProofingSuggestion) {
        const type = suggestion.type.toLowerCase().replace(/[\s-]+/g, "_");
        return (
            type === "remove_chapter" ||
            type === "chapter_delete" ||
            type === "delete_chapter"
        );
    }

    function differsOnlyByDeDiDe(original: string, replacement: string) {
        if (!original || original.length !== replacement.length) return false;
        let changed = false;
        for (let i = 0; i < original.length; i += 1) {
            if (original[i] === replacement[i]) continue;
            if (
                !/[的地得]/.test(original[i]) ||
                !/[的地得]/.test(replacement[i])
            ) {
                return false;
            }
            changed = true;
        }
        return changed;
    }

    function isBracketedNarrativeText(text: string) {
        const trimmed = text.trim();
        return /^[（(【\[][\s\S]{1,160}[）)】\]]$/.test(trimmed);
    }

    function containsEmojiOrSymbolOnly(text: string) {
        const trimmed = text.trim();
        if (!trimmed) return false;
        if (/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(trimmed)) return true;
        if (/^[^\p{L}\p{N}\s]{1,12}$/u.test(trimmed)) return true;
        if (/^[TtＴｔ]{2,}$/.test(trimmed)) return true;
        if (
            /^[QAQqwQW；;:：'"\-_=+~^*#@!！?？<>/\\|()[\]{}【】（）…。，、·]+$/u.test(
                trimmed,
            )
        )
            return true;
        return false;
    }

    function changesLeadingIndent(original: string, replacement: string) {
        const originalIndent = original.match(/^\s+/)?.[0] || "";
        const replacementIndent = replacement.match(/^\s+/)?.[0] || "";
        return originalIndent.length > replacementIndent.length;
    }

    function isShortNameLikeReplacement(original: string, replacement: string) {
        const o = original.trim();
        const r = replacement.trim();
        if (o === r || o.length > 4 || r.length > 4) return false;
        if (
            /^[A-Za-z]{1,4}[\u4e00-\u9fff]+$/.test(o) &&
            /^[\u4e00-\u9fff]+$/.test(r)
        )
            return true;
        return (
            /^[\u4e00-\u9fffA-Za-z·.]{1,4}$/.test(o) &&
            /^[\u4e00-\u9fffA-Za-z·.]{1,4}$/.test(r)
        );
    }

    function isStylePreferenceReplacement(
        original: string,
        replacement: string,
    ) {
        const pair = `${original.trim()}=>${replacement.trim()}`;
        return /如同=>如果|好像=>像|仿佛=>像|似乎=>好像|大概=>可能|也许=>可能|可以=>能够|一些=>一系列/.test(
            pair,
        );
    }

    function getAiProofingRiskReason(row: AiProofingRow) {
        const type = row.type.toLowerCase().replace(/[\s-]+/g, "_");
        if (row.fullChapterRemoval || type === "remove_chapter")
            return t("整章移除风险高");
        if (
            (type === "delete" || row.replacement === "") &&
            containsEmojiOrSymbolOnly(row.original)
        )
            return t("疑似表情/特殊符号");
        if (
            (type === "delete" || row.replacement === "") &&
            isBracketedNarrativeText(row.original)
        )
            return t("括号内描述不删除");
        if (changesLeadingIndent(row.original, row.replacement))
            return t("保留段首缩进");
        if (isShortNameLikeReplacement(row.original, row.replacement))
            return t("疑似人名/专名");
        if (isStylePreferenceReplacement(row.original, row.replacement))
            return t("疑似风格改写");
        return "";
    }

    function isAiProofingUnsafeSuggestion(row: AiProofingRow) {
        return Boolean(getAiProofingRiskReason(row));
    }

    function isAiProofingHardBlockedSuggestion(row: AiProofingRow) {
        const type = row.type.toLowerCase().replace(/[\s-]+/g, "_");
        if (row.fullChapterRemoval || type === "remove_chapter") return true;
        if (
            (type === "delete" || row.replacement === "") &&
            containsEmojiOrSymbolOnly(row.original)
        )
            return true;
        if (
            (type === "delete" || row.replacement === "") &&
            isBracketedNarrativeText(row.original)
        )
            return true;
        if (changesLeadingIndent(row.original, row.replacement)) return true;
        return false;
    }

    function isAiProofingAutoApplySuggestion(suggestion: AiProofingSuggestion) {
        const type = suggestion.type.toLowerCase().replace(/[\s-]+/g, "_");
        const reason = `${suggestion.reason} ${suggestion.original} ${suggestion.replacement}`;
        return (
            type === "punctuation" ||
            reason.includes("的地得") ||
            differsOnlyByDeDiDe(suggestion.original, suggestion.replacement) ||
            /[的地得][”"]?\s*应为\s*[“"]?[的地得]/.test(reason)
        );
    }

    function buildLocalEllipsisRows(
        chapter: {
            id: string;
            title: string;
            startOffset: number;
            text: string;
        },
        lineOffsets: number[],
    ) {
        const rows: AiProofingRow[] = [];
        const pattern = /(\.{3,}|。{2,}|…+)/g;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(chapter.text))) {
            const original = match[0];
            if (original === "……") continue;
            const before = chapter.text[Math.max(0, match.index - 1)] || "";
            const after = chapter.text[match.index + original.length] || "";
            if (
                /^\.+$/.test(original) &&
                /[A-Za-z0-9]/.test(before) &&
                /[A-Za-z0-9]/.test(after)
            ) {
                continue;
            }
            const globalStart = chapter.startOffset + match.index;
            const globalEnd = globalStart + original.length;
            const pos = offsetToLineChar(lineOffsets, globalStart);
            rows.push({
                id: `${chapter.id}-ellipsis-${globalStart}`,
                chapterTitle: chapter.title,
                original,
                replacement: "……",
                reason: t("省略号应使用标准完整省略号"),
                type: "punctuation",
                confidence: 1,
                lineStart: pos.line,
                startChar: pos.char,
                endChar: pos.char + original.length,
                globalStart,
                globalEnd,
            });
        }
        return rows;
    }

    function getAiProofingCacheKey(path = filePath) {
        if (!path || path === "请打开一本小说...") return "";
        return aiProofingCacheKey(path);
    }

    function compactAiProofingLogText(text: string, limit = 180) {
        const compact = text.replace(/\s+/g, " ").trim();
        return compact.length > limit
            ? `${compact.slice(0, limit)}...`
            : compact;
    }

    function logAiProofingSuggestion(
        stage: string,
        row: AiProofingRow | AiProofingSuggestion,
        chapterTitle: string,
        extra = "",
    ) {
        appendAiProofingLog(
            [
                t("建议/{stage}：{chapter}", {
                    stage,
                    chapter: chapterTitle,
                }),
                `${row.type} ${(Number(row.confidence || 0) * 100).toFixed(0)}%`,
                `${compactAiProofingLogText(row.original)} -> ${compactAiProofingLogText(row.replacement || t("删除"))}`,
                row.reason ? t("原因：{reason}", { reason: row.reason }) : "",
                extra,
            ]
                .filter(Boolean)
                .join("；"),
        );
    }

    function buildAiProofingLogContent(logPath = "") {
        const rows = aiProofingRows.map((row) => ({
            chapterTitle: row.chapterTitle,
            original: row.original,
            replacement: row.replacement,
            reason: row.reason,
            type: row.type,
            confidence: row.confidence,
            lineStart: row.lineStart,
            fullChapterRemoval: Boolean(row.fullChapterRemoval),
        }));
        const header = [
            `TXT: ${filePath}`,
            t("模型: {model}", { model: aiProofingConfig.model }),
            t("范围: {scope}", {
                scope:
                    aiProofingScope === "all"
                        ? t("全书逐章")
                        : aiProofingScope === "volume"
                          ? t("当前卷")
                          : t("当前章"),
            }),
            t("时间: {time}", {
                time: formatDateTimeLocalized(new Date()),
            }),
            logPath ? t("日志文件: {path}", { path: logPath }) : "",
        ].filter(Boolean);
        return [
            ...header,
            "",
            t("===== 日志 ====="),
            aiProofingLogs.join("\n") || t("暂无日志"),
            "",
            t("===== 当前人工建议 ====="),
            rows.length
                ? JSON.stringify(rows, null, 2)
                : t("暂无待人工审核建议"),
        ].join("\n");
    }

    function saveAiProofingCache(logPath = "") {
        const key = getAiProofingCacheKey();
        if (!key) return;
        const state: AiProofingCacheState = {
            filePath,
            contentMd5: epubMeta.md5 || "",
            savedAt: Date.now(),
            model: aiProofingConfig.model,
            scope: aiProofingScope,
            view: aiProofingView,
            rows: aiProofingRows,
            selectedIds: Array.from(aiProofingSelectedIds),
            logs: aiProofingLogs,
            approvalBatches: aiApprovalAppliedBatches,
            message: proofMessage,
            logPath,
        };
        try {
            localStorage.setItem(key, JSON.stringify(state));
        } catch (error) {
            console.warn("保存智能校对缓存失败:", error);
        }
    }

    function loadAiProofingCache() {
        const key = getAiProofingCacheKey();
        if (!key) return;
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return;
            const state = JSON.parse(raw) as Partial<AiProofingCacheState>;
            if (!Array.isArray(state.rows) || !Array.isArray(state.logs))
                return;
            if (
                state.contentMd5 &&
                epubMeta.md5 &&
                state.contentMd5 !== epubMeta.md5
            ) {
                aiProofingRows = [];
                aiProofingSelectedIds = new Set();
                aiProofingLogs = [
                    `[${formatTimeLocalized()}] ${t("已跳过旧校对缓存：当前文本内容已变化")}`,
                ];
                proofMessage = t("旧智能校对缓存已跳过：当前文本内容已变化");
                return;
            }
            aiProofingScope =
                state.scope === "all" ||
                state.scope === "volume" ||
                state.scope === "current"
                    ? state.scope
                    : "current";
            aiProofingView =
                state.view === "log" || state.view === "approval"
                    ? state.view
                    : "suggestions";
            aiProofingRows = state.rows as AiProofingRow[];
            const validIds = new Set(aiProofingRows.map((row) => row.id));
            aiProofingSelectedIds = new Set(
                (state.selectedIds || []).filter((id) => validIds.has(id)),
            );
            aiProofingLogs = state.logs;
            aiApprovalAppliedBatches = Array.isArray(state.approvalBatches)
                ? state.approvalBatches
                : [];
            proofMessage =
                state.message ||
                (aiProofingRows.length
                    ? t("已恢复 {count} 条智能校对建议", {
                          count: aiProofingRows.length,
                      })
                    : "");
        } catch (error) {
            console.warn("读取智能校对缓存失败:", error);
        }
    }

    async function persistAiProofingLogFile() {
        if (
            !filePath ||
            filePath === "请打开一本小说..." ||
            aiProofingLogs.length === 0
        ) {
            saveAiProofingCache();
            return "";
        }
        try {
            const path = await platform.invoke<string>("save_ai_proofing_log", {
                txtPath: filePath,
                model: aiProofingConfig.model,
                content: buildAiProofingLogContent(),
            });
            appendAiProofingLog(t("日志已保存：{path}", { path }));
            saveAiProofingCache(path);
            return path;
        } catch (error) {
            appendAiProofingLog(t("日志保存失败：{error}", { error }));
            saveAiProofingCache();
            return "";
        }
    }

    function parseAiProofingSuggestions(
        content: string,
    ): AiProofingSuggestion[] {
        const trimmed = content
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/i, "");
        let parsed: any;
        try {
            parsed = JSON.parse(trimmed);
        } catch (error) {
            const recovered =
                recoverAiProofingSuggestionsFromPartialJson(trimmed);
            if (recovered.length > 0) return recovered;
            throw error;
        }
        const source = Array.isArray(parsed) ? parsed : parsed?.suggestions;
        if (!Array.isArray(source)) return [];
        return normalizeAiProofingSuggestions(source);
    }

    function normalizeAiProofingSuggestions(
        source: any[],
    ): AiProofingSuggestion[] {
        return source
            .map((item: any) => ({
                original: String(item?.original || ""),
                replacement: String(item?.replacement ?? ""),
                reason: readAiProofingReason(item),
                type: String(item?.type || "other"),
                confidence: Math.max(
                    0,
                    Math.min(1, Number(item?.confidence) || 0),
                ),
            }))
            .filter(
                (item) => item.original && item.original !== item.replacement,
            );
    }

    function readAiProofingReason(item: any) {
        return String(
            item?.reason ??
                item?.["原因"] ??
                item?.explanation ??
                item?.["理由"] ??
                item?.note ??
                item?.comment ??
                "",
        ).trim();
    }

    function recoverAiProofingSuggestionsFromPartialJson(
        content: string,
    ): AiProofingSuggestion[] {
        const suggestions: any[] = [];
        const objectPattern =
            /\{\s*"original"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"replacement"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"reason"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"type"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"confidence"\s*:\s*([0-9.]+)[^}]*\}/g;
        let match: RegExpExecArray | null;
        while ((match = objectPattern.exec(content))) {
            try {
                suggestions.push({
                    original: JSON.parse(`"${match[1]}"`),
                    replacement: JSON.parse(`"${match[2]}"`),
                    reason: JSON.parse(`"${match[3]}"`),
                    type: JSON.parse(`"${match[4]}"`),
                    confidence: Number(match[5]),
                });
            } catch (_) {}
        }
        return normalizeAiProofingSuggestions(suggestions);
    }

    function buildAiUserPrompt(chapterTitle: string, chapterText: string) {
        const extra = aiProofingConfig.extraPrompt.trim();
        return [
            `章节标题：${chapterTitle || "未命名章节"}`,
            extra ? `用户额外要求：${extra}` : "",
            "请根据系统校对标准检查以下章节，只输出 JSON：",
            chapterText,
        ]
            .filter(Boolean)
            .join("\n\n");
    }

    function parseAiApprovalDecisions(content: string): AiProofingApproval[] {
        const trimmed = content
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/i, "");
        const parsed = JSON.parse(trimmed);
        const source = Array.isArray(parsed) ? parsed : parsed?.decisions;
        if (!Array.isArray(source)) return [];
        return source
            .map((item: any) => ({
                original: String(item?.original || ""),
                approved: Boolean(item?.approved),
                reason: readAiProofingReason(item),
            }))
            .filter((item) => item.original);
    }

    function buildAiApprovalPrompt(
        chapterTitle: string,
        chapterText: string,
        rows: AiProofingRow[],
    ) {
        const suggestions = rows.map((row) => ({
            original: row.original,
            replacement: row.replacement,
            reason: row.reason,
            type: row.type,
            confidence: row.confidence,
        }));
        return [
            `章节标题：${chapterTitle || "未命名章节"}`,
            "正文：",
            chapterText,
            "待审批建议 JSON：",
            JSON.stringify({ suggestions }, null, 2),
        ].join("\n\n");
    }

    async function approveAiProofingRows(
        chapterTitle: string,
        chapterText: string,
        rows: AiProofingRow[],
    ) {
        if (!aiProofingConfig.autoApprove || rows.length === 0) {
            return { approvedRows: [] as AiProofingRow[], pendingRows: rows };
        }
        appendAiProofingLog(
            t("自动审批：{chapter}，待审 {count} 条", {
                chapter: chapterTitle,
                count: rows.length,
            }),
        );
        try {
            const response = await platform.invoke<AiProofingResponse>(
                "run_ai_proofing",
                {
                    request: {
                        config: proofingConfigForProvider(
                            txtAiProofingConfig.approvalProviderId,
                        ),
                        systemPrompt: AI_APPROVAL_SYSTEM_PROMPT,
                        userPrompt: buildAiApprovalPrompt(
                            chapterTitle,
                            chapterText,
                            rows,
                        ),
                    },
                },
            );
            const decisions = parseAiApprovalDecisions(response.content);
            const approvedKeys = new Set(
                decisions
                    .filter((item) => item.approved)
                    .map((item) => item.original),
            );
            const approvedRows = rows.filter((row) =>
                approvedKeys.has(row.original),
            );
            const pendingRows = rows.filter(
                (row) => !approvedKeys.has(row.original),
            );
            appendAiProofingLog(
                t("自动审批完成：通过 {approved} 条，存疑 {pending} 条", {
                    approved: approvedRows.length,
                    pending: pendingRows.length,
                }),
            );
            return { approvedRows, pendingRows };
        } catch (error) {
            appendAiProofingLog(
                t("自动审批失败，全部转人工审核：{error}", { error }),
            );
            return { approvedRows: [] as AiProofingRow[], pendingRows: rows };
        }
    }

    async function runAiProofing() {
        await loadSharedLibrarySettings();
        aiProofingConfig = proofingConfigForProvider(
            txtAiProofingConfig.providerId,
        );
        if (
            !aiProofingConfig.apiKey.trim() ||
            !aiProofingConfig.baseUrl.trim() ||
            !aiProofingConfig.model.trim()
        ) {
            proofMessage = t("请先补全 API 地址、Key 和模型名");
            return;
        }
        if (!fileContent.trim()) {
            proofMessage = t("请先打开文本文件");
            return;
        }
        if (flatToc.length === 0) {
            await scanToc(fileContent);
        }

        const cursorLine = getEditorCursorLineNumber();
        const chapters = currentProofingChapters(aiProofingScope, cursorLine);
        aiProofingRows = [];
        aiProofingSelectedIds = new Set();
        aiProofingLogs = [];
        aiProofingView = "suggestions";
        aiProofingRunning = true;
        aiProofingAbortRequested = false;
        const lineOffsets = buildLineOffsets(fileContent);
        let skipped = 0;
        let accepted = 0;
        let pendingRows: AiProofingRow[] = [];
        let autoApplyRows: AiProofingRow[] = [];
        let approvedApplyRows: AiProofingRow[] = [];

        try {
            const scopeLabel =
                aiProofingScope === "all"
                    ? t("全书逐章")
                    : aiProofingScope === "volume"
                      ? t("当前卷")
                      : t("当前章");
            appendAiProofingLog(
                t("开始智能校对：{scope}，指针行 {line}，共 {count} 章", {
                    scope: scopeLabel,
                    line: cursorLine || t("未知"),
                    count: chapters.length,
                }),
            );
            for (let i = 0; i < chapters.length; i++) {
                if (aiProofingAbortRequested) {
                    appendAiProofingLog(t("用户请求停止，结束剩余章节"));
                    break;
                }
                const chapter = chapters[i];
                if (chapter.text.length > aiProofingConfig.maxChapterChars) {
                    skipped++;
                    proofMessage = t("跳过超长章节：{title}", {
                        title: chapter.title,
                    });
                    appendAiProofingLog(
                        t(
                            "跳过超长章节 {current}/{total}：{title}（{count} 字）",
                            {
                                current: i + 1,
                                total: chapters.length,
                                title: chapter.title,
                                count: chapter.text.length,
                            },
                        ),
                    );
                    continue;
                }
                proofMessage = t("智能校对中 {current}/{total}：{title}", {
                    current: i + 1,
                    total: chapters.length,
                    title: chapter.title,
                });
                appendAiProofingLog(
                    t(
                        "请求章节 {current}/{total}：{title}（发送 {count} 字）",
                        {
                            current: i + 1,
                            total: chapters.length,
                            title: chapter.title,
                            count: chapter.text.length,
                        },
                    ),
                );
                let suggestions: AiProofingSuggestion[] = [];
                try {
                    const response = await platform.invoke<AiProofingResponse>(
                        "run_ai_proofing",
                        {
                            request: {
                                config: aiProofingConfig,
                                systemPrompt: AI_PROOFING_SYSTEM_PROMPT,
                                userPrompt: buildAiUserPrompt(
                                    chapter.title,
                                    chapter.text,
                                ),
                            },
                        },
                    );
                    try {
                        suggestions = parseAiProofingSuggestions(
                            response.content,
                        );
                    } catch (parseError) {
                        appendAiProofingLog(
                            t("响应 JSON 解析失败：{title}；{error}", {
                                title: chapter.title,
                                error: parseError,
                            }),
                        );
                        appendAiProofingLog(
                            t("响应片段：{content}", {
                                content: response.content
                                    .slice(0, 500)
                                    .replace(/\s+/g, " "),
                            }),
                        );
                        throw parseError;
                    }
                    if (
                        suggestions.length > 0 &&
                        !response.content.trim().endsWith("}")
                    ) {
                        appendAiProofingLog(
                            t("响应可能被截断，已采用 {count} 条完整建议", {
                                count: suggestions.length,
                            }),
                        );
                    }
                    for (const suggestion of suggestions) {
                        logAiProofingSuggestion(
                            t("返回结果"),
                            suggestion,
                            chapter.title,
                        );
                    }
                } catch (error) {
                    appendAiProofingLog(
                        t("章节失败：{title}；{error}", {
                            title: chapter.title,
                            error,
                        }),
                    );
                    throw error;
                }
                const chapterRows: AiProofingRow[] = [];
                const usedOffsets = new Set<number>();
                const localEllipsisRows = buildLocalEllipsisRows(
                    chapter,
                    lineOffsets,
                );
                for (const row of localEllipsisRows) {
                    usedOffsets.add(row.globalStart - chapter.startOffset);
                }
                for (const suggestion of suggestions) {
                    const fullChapterRemoval =
                        isAiFullChapterRemoval(suggestion);
                    const localStart = fullChapterRemoval
                        ? 0
                        : chapter.text.indexOf(suggestion.original);
                    if (localStart < 0 || usedOffsets.has(localStart)) {
                        appendAiProofingLog(
                            t("忽略未匹配建议：{title} / {type} / {reason}", {
                                title: chapter.title,
                                type: suggestion.type,
                                reason:
                                    suggestion.reason ||
                                    suggestion.original.slice(0, 20),
                            }),
                        );
                        logAiProofingSuggestion(
                            t("未匹配"),
                            suggestion,
                            chapter.title,
                        );
                        continue;
                    }
                    usedOffsets.add(localStart);
                    const globalStart = chapter.startOffset + localStart;
                    const globalEnd = fullChapterRemoval
                        ? chapter.startOffset + chapter.text.length
                        : globalStart + suggestion.original.length;
                    const pos = offsetToLineChar(lineOffsets, globalStart);
                    chapterRows.push({
                        ...suggestion,
                        id: `${chapter.id}-${globalStart}-${chapterRows.length}`,
                        chapterTitle: chapter.title,
                        original: fullChapterRemoval
                            ? chapter.title
                            : suggestion.original,
                        replacement: fullChapterRemoval
                            ? ""
                            : suggestion.replacement,
                        fullChapterRemoval,
                        lineStart: pos.line,
                        startChar: pos.char,
                        endChar: fullChapterRemoval
                            ? pos.char +
                              Math.min(
                                  chapter.title.length || 1,
                                  chapter.text.length,
                              )
                            : pos.char + suggestion.original.length,
                        globalStart,
                        globalEnd,
                    });
                }
                const allChapterRows = [...localEllipsisRows, ...chapterRows];
                const safeChapterRows: AiProofingRow[] = [];
                const blockedManualRows: AiProofingRow[] = [];
                let blockedRows = 0;
                for (const row of allChapterRows) {
                    const riskReason = getAiProofingRiskReason(row);
                    if (riskReason && isAiProofingHardBlockedSuggestion(row)) {
                        blockedRows++;
                        appendAiProofingLog(
                            t(
                                "拦截高风险建议：{original} -> {replacement}（{reason}）",
                                {
                                    original: row.original,
                                    replacement: row.replacement || t("删除"),
                                    reason: riskReason,
                                },
                            ),
                        );
                        logAiProofingSuggestion(
                            t("已拦截"),
                            row,
                            row.chapterTitle,
                            t("风险：{reason}", { reason: riskReason }),
                        );
                        blockedManualRows.push(row);
                    } else {
                        safeChapterRows.push(row);
                    }
                }
                const autoRows = safeChapterRows.filter((row) =>
                    isAiProofingAutoApplySuggestion(row),
                );
                const manualCandidates = safeChapterRows.filter(
                    (row) => !isAiProofingAutoApplySuggestion(row),
                );
                const approvalResult = await approveAiProofingRows(
                    chapter.title,
                    chapter.text,
                    manualCandidates,
                );
                const approvedRows = approvalResult.approvedRows;
                const manualRows = [
                    ...approvalResult.pendingRows,
                    ...blockedManualRows,
                ];
                if (autoRows.length > 0) {
                    appendAiProofingLog(
                        t("自动应用：{chapter}，{count} 条标点/的地得修正", {
                            chapter: chapter.title,
                            count: autoRows.length,
                        }),
                    );
                    for (const row of autoRows) {
                        appendAiProofingLog(
                            t("自动：{original} -> {replacement}（{reason}）", {
                                original: row.original,
                                replacement: row.replacement || t("删除"),
                                reason: row.reason,
                            }),
                        );
                        logAiProofingSuggestion(
                            t("自动应用"),
                            row,
                            row.chapterTitle,
                        );
                    }
                }
                if (approvedRows.length > 0) {
                    appendAiProofingLog(
                        t("审批通过自动应用：{chapter}，{count} 条", {
                            chapter: chapter.title,
                            count: approvedRows.length,
                        }),
                    );
                    for (const row of approvedRows) {
                        appendAiProofingLog(
                            t(
                                "审批通过：{original} -> {replacement}（{reason}）",
                                {
                                    original: row.original,
                                    replacement: row.replacement || t("删除"),
                                    reason: row.reason,
                                },
                            ),
                        );
                        logAiProofingSuggestion(
                            t("AI 审批通过"),
                            row,
                            row.chapterTitle,
                        );
                    }
                }
                for (const row of manualRows) {
                    logAiProofingSuggestion(
                        t("待人工审核"),
                        row,
                        row.chapterTitle,
                    );
                }
                autoApplyRows = [...autoApplyRows, ...autoRows];
                approvedApplyRows = [...approvedApplyRows, ...approvedRows];
                pendingRows = [...pendingRows, ...manualRows];
                accepted += manualRows.length;
                aiProofingRows = pendingRows;
                appendAiProofingLog(
                    t(
                        "完成章节：{chapter}，返回 {returned} 条，本地 {local} 条，自动 {auto} 条，建议 {suggested} 条，拦截 {blocked} 条",
                        {
                            chapter: chapter.title,
                            returned: suggestions.length,
                            local: localEllipsisRows.length,
                            auto: autoRows.length + approvedRows.length,
                            suggested: manualRows.length,
                            blocked: blockedRows,
                        },
                    ),
                );
            }
            if (autoApplyRows.length > 0) {
                const result = applyAiProofingRowsToText(
                    autoApplyRows,
                    fileContent,
                );
                if (result.changed > 0) {
                    await applyProofResult({
                        text: result.text,
                        changedCount: result.changed,
                        message: t("已自动应用 {count} 条标点/的地得修正", {
                            count: result.changed,
                        }),
                    });
                    pendingRows = shiftAiProofingRowsAfterEdits(
                        pendingRows,
                        result.edits,
                    );
                    approvedApplyRows = shiftAiProofingRowsAfterEdits(
                        approvedApplyRows,
                        result.edits,
                    );
                    aiProofingRows = pendingRows;
                    appendAiProofingLog(
                        t("已自动写入 {count} 条修正", {
                            count: result.changed,
                        }),
                    );
                } else {
                    appendAiProofingLog(
                        t("自动修正未写入：原文已变化或未匹配"),
                    );
                }
            }
            if (approvedApplyRows.length > 0) {
                const beforeText = fileContent;
                const result = applyAiProofingRowsToText(
                    approvedApplyRows,
                    fileContent,
                    { allowUnsafe: true },
                );
                if (result.changed > 0) {
                    await applyProofResult({
                        text: result.text,
                        changedCount: result.changed,
                        message: t("已应用 {count} 条 AI 审批建议", {
                            count: result.changed,
                        }),
                    });
                    pendingRows = shiftAiProofingRowsAfterEdits(
                        pendingRows,
                        result.edits,
                    );
                    aiProofingRows = pendingRows;
                    aiApprovalAppliedBatches = [
                        ...aiApprovalAppliedBatches,
                        {
                            id: `approval-${Date.now()}`,
                            chapterTitle:
                                approvedApplyRows[0]?.chapterTitle ||
                                t("AI 审批"),
                            rows: approvedApplyRows.filter((row) =>
                                result.appliedIds.has(row.id),
                            ),
                            beforeText,
                            afterText: result.text,
                            appliedAt: Date.now(),
                            reverted: false,
                        },
                    ];
                    appendAiProofingLog(
                        t("已写入 AI 审批修正 {count} 条，可在审批页撤销", {
                            count: result.changed,
                        }),
                    );
                } else {
                    appendAiProofingLog(
                        t("AI 审批修正未写入：原文已变化或未匹配"),
                    );
                }
            }
            await updateMd5(fileContent);
            aiProofingSelectedIds = new Set(
                aiProofingRows.map((row) => row.id),
            );
            proofMessage = aiProofingAbortRequested
                ? t("已停止，找到 {count} 条建议", {
                      count: aiProofingRows.length,
                  })
                : t("智能校对完成，找到 {count} 条建议", {
                      count: accepted,
                  }) +
                  (skipped
                      ? t("，跳过 {count} 个超长章节", { count: skipped })
                      : "");
            appendAiProofingLog(proofMessage);
        } catch (error) {
            console.error("智能校对失败:", error);
            proofMessage = t("智能校对失败：{error}", { error });
            appendAiProofingLog(proofMessage);
        } finally {
            aiProofingRunning = false;
            aiProofingAbortRequested = false;
            await persistAiProofingLogFile();
        }
    }

    function applyAiProofingRowsToText(
        rows: AiProofingRow[],
        sourceText: string,
        options: { allowUnsafe?: boolean } = {},
    ) {
        const sorted = [...rows].sort((a, b) => b.globalStart - a.globalStart);
        let text = sourceText;
        let changed = 0;
        const appliedIds = new Set<string>();
        const edits: Array<{
            start: number;
            oldLength: number;
            newLength: number;
        }> = [];

        for (const row of sorted) {
            if (!options.allowUnsafe && isAiProofingUnsafeSuggestion(row))
                continue;
            const removeLength = row.globalEnd - row.globalStart;
            const current = text.slice(
                row.globalStart,
                row.globalStart + removeLength,
            );
            if (row.fullChapterRemoval) {
                continue;
            }
            if (current !== row.original) continue;
            text =
                text.slice(0, row.globalStart) +
                row.replacement +
                text.slice(row.globalStart + row.original.length);
            changed++;
            appliedIds.add(row.id);
            edits.push({
                start: row.globalStart,
                oldLength: row.original.length,
                newLength: row.replacement.length,
            });
        }

        return { text, changed, appliedIds, edits };
    }

    function shiftAiProofingRowsAfterEdits(
        rows: AiProofingRow[],
        edits: Array<{ start: number; oldLength: number; newLength: number }>,
    ) {
        if (edits.length === 0) return rows;
        const orderedEdits = [...edits].sort((a, b) => a.start - b.start);
        return rows.map((row) => {
            let delta = 0;
            for (const edit of orderedEdits) {
                if (edit.start < row.globalStart) {
                    delta += edit.newLength - edit.oldLength;
                }
            }
            if (delta === 0) return row;
            return {
                ...row,
                globalStart: row.globalStart + delta,
                globalEnd: row.globalEnd + delta,
            };
        });
    }

    function stopAiProofing() {
        aiProofingAbortRequested = true;
        proofMessage = t("正在停止智能校对...");
    }

    function toggleAiProofingRow(rowId: string, checked: boolean) {
        const next = new Set(aiProofingSelectedIds);
        if (checked) next.add(rowId);
        else next.delete(rowId);
        aiProofingSelectedIds = next;
        saveAiProofingCache();
    }

    function setAllAiProofingRows(checked: boolean) {
        aiProofingSelectedIds = checked
            ? new Set(aiProofingRows.map((row) => row.id))
            : new Set();
        saveAiProofingCache();
    }

    function jumpToAiProofingRow(row: AiProofingRow) {
        editorComponent?.selectMatch(row.lineStart, row.startChar, row.endChar);
        proofMessage = t("已定位到智能校对建议");
    }

    function compactAiTooltipText(value: string, maxLength = 160) {
        const compact = value.replace(/\s+/g, " ").trim();
        return compact.length > maxLength
            ? `${compact.slice(0, maxLength - 1)}…`
            : compact;
    }

    function compactAiProofingCellText(value: string, maxLength = 34) {
        return compactAiTooltipText(value || t("删除"), maxLength);
    }

    function aiProofingReasonText(
        row: Pick<AiProofingSuggestion, "reason" | "type">,
    ) {
        const reason = String(row.reason || "").trim();
        if (reason) return reason;
        const type = String(row.type || "").trim();
        return type
            ? t("未返回具体原因（类型：{type}）", { type })
            : t("未返回具体原因");
    }

    function buildAiProofingReplacementPreview(row: AiProofingRow) {
        if (row.fullChapterRemoval) {
            return t("修改后：整章移除");
        }
        return t("修改后：{replacement}", {
            replacement: compactAiTooltipText(row.replacement || t("删除")),
        });
    }

    function buildAiProofingReplacementTooltip(row: AiProofingRow) {
        return [
            t("类型：{type}", { type: row.type }),
            t("置信度：{value}%", {
                value: (row.confidence * 100).toFixed(0),
            }),
            t("原因：{reason}", {
                reason: aiProofingReasonText(row),
            }),
            buildAiProofingReplacementPreview(row),
        ].join("\n");
    }

    async function applySelectedAiProofingRows() {
        const selected = aiProofingRows
            .filter((row) => aiProofingSelectedIds.has(row.id))
            .sort((a, b) => b.globalStart - a.globalStart);
        if (selected.length === 0) return;
        const result = applyAiProofingRowsToText(selected, fileContent, {
            allowUnsafe: true,
        });
        await applyProofResult({
            text: result.text,
            changedCount: result.changed,
            message:
                result.changed > 0
                    ? t("已应用 {count} 条智能校对建议", {
                          count: result.changed,
                      })
                    : t("原文已变化，未应用任何建议"),
        });
        if (result.changed > 0) {
            const remainingRows = aiProofingRows.filter(
                (row) => !result.appliedIds.has(row.id),
            );
            aiProofingRows = shiftAiProofingRowsAfterEdits(
                remainingRows,
                result.edits,
            );
            aiProofingSelectedIds = new Set(
                aiProofingRows.map((row) => row.id),
            );
            appendAiProofingLog(
                t("人工应用：{applied} 条，剩余 {remaining} 条", {
                    applied: result.changed,
                    remaining: aiProofingRows.length,
                }),
            );
        }
        saveAiProofingCache();
    }

    async function revertAiApprovalRow(batchId: string, rowId: string) {
        const batch = aiApprovalAppliedBatches.find(
            (item) => item.id === batchId,
        );
        if (!batch || batch.reverted || fileContent !== batch.afterText) {
            proofMessage = t("当前文本已变化，无法安全撤销该审批");
            appendAiProofingLog(
                t("审批撤销失败：{chapter} / {row}，文本已变化", {
                    chapter: batch?.chapterTitle || batchId,
                    row: rowId,
                }),
            );
            return;
        }
        const targetRow = batch.rows.find((row) => row.id === rowId);
        if (!targetRow) {
            proofMessage = t("未找到对应审批结果");
            return;
        }
        if (batch.revertedRowIds?.includes(rowId)) {
            proofMessage = t("该审批结果已撤销");
            return;
        }
        const revertedRows = new Set(batch.revertedRowIds || []);
        const remainingRows = batch.rows.filter(
            (row) => !revertedRows.has(row.id) && row.id !== rowId,
        );
        const reapplyResult = applyAiProofingRowsToText(
            remainingRows,
            batch.beforeText,
        );
        if (reapplyResult.changed !== remainingRows.length) {
            proofMessage = t("当前文本已变化，无法安全撤销该审批");
            appendAiProofingLog(
                t("审批撤销失败：{chapter} / {row}，重建文本未完全匹配", {
                    chapter: batch.chapterTitle,
                    row: targetRow.original,
                }),
            );
            return;
        }
        await applyProofResult({
            text: reapplyResult.text,
            changedCount: 1,
            message: t("已撤销 1 条 AI 审批改动"),
        });
        aiApprovalAppliedBatches = aiApprovalAppliedBatches.map((item) =>
            item.id === batchId
                ? {
                      ...item,
                      afterText: reapplyResult.text,
                      reverted: remainingRows.length === 0,
                      revertedRowIds: [...revertedRows, rowId],
                  }
                : item,
        );
        appendAiProofingLog(
            t("审批撤销：{chapter} / {row}", {
                chapter: batch.chapterTitle,
                row: targetRow.original,
            }),
        );
        saveAiProofingCache();
    }

    async function reapplyAiApprovalRow(batchId: string, rowId: string) {
        const batch = aiApprovalAppliedBatches.find(
            (item) => item.id === batchId,
        );
        if (!batch || fileContent !== batch.afterText) {
            proofMessage = t("当前文本已变化，无法安全恢复该审批");
            appendAiProofingLog(
                t("审批恢复失败：{chapter} / {row}，文本已变化", {
                    chapter: batch?.chapterTitle || batchId,
                    row: rowId,
                }),
            );
            return;
        }
        const targetRow = batch.rows.find((row) => row.id === rowId);
        if (!targetRow) {
            proofMessage = t("未找到对应审批结果");
            return;
        }
        const revertedRows = new Set(batch.revertedRowIds || []);
        if (!revertedRows.has(rowId)) {
            proofMessage = t("该审批结果当前已处于应用状态");
            return;
        }
        const activeRows = batch.rows.filter(
            (row) => !revertedRows.has(row.id),
        );
        const nextRows = [...activeRows, targetRow].sort(
            (a, b) => b.globalStart - a.globalStart,
        );
        const reapplyResult = applyAiProofingRowsToText(
            nextRows,
            batch.beforeText,
        );
        if (reapplyResult.changed !== nextRows.length) {
            proofMessage = t("当前文本已变化，无法安全恢复该审批");
            appendAiProofingLog(
                t("审批恢复失败：{chapter} / {row}，重建文本未完全匹配", {
                    chapter: batch.chapterTitle,
                    row: targetRow.original,
                }),
            );
            return;
        }
        await applyProofResult({
            text: reapplyResult.text,
            changedCount: 1,
            message: t("已恢复 1 条 AI 审批改动"),
        });
        revertedRows.delete(rowId);
        aiApprovalAppliedBatches = aiApprovalAppliedBatches.map((item) =>
            item.id === batchId
                ? {
                      ...item,
                      afterText: reapplyResult.text,
                      reverted: false,
                      revertedRowIds: Array.from(revertedRows),
                  }
                : item,
        );
        appendAiProofingLog(
            t("审批恢复：{chapter} / {row}", {
                chapter: batch.chapterTitle,
                row: targetRow.original,
            }),
        );
        saveAiProofingCache();
    }

    // 查找替换状态
    let findPattern = "";
    let replacePattern = "";
    let replaceMsg = "";
    let isRegex = false;
    let allMatches: MatchLocation[] = [];
    let currentMatchIndex = -1;

    // 校对面板状态
    let proofActiveTab: "toc" | "builtin" | "check" | "ai" = "check";
    let proofTextTool: "builtin" | "convert" = "builtin";
    let proofTitleScope: ProofTitleScope = "all";
    let proofTitleRegex = "";
    let proofVolumeNumberStyle: ProofNumberStyle = "chinese";
    let proofChapterNumberStyle: ProofNumberStyle = "arabic";
    let proofPerVolume = false;
    let proofPreviewRows: ProofTitlePreviewRow[] = [];
    let proofCollapsedVolumeKeys = new Set<string>();
    let proofPreviewMessage = "";
    let proofBuiltinRule: ProofBuiltinRuleId = "title-brackets";
    let proofRegexPreviewRows: ProofRegexPreviewRow[] = [];
    let proofRegexSelectedIds = new Set<string>();
    let builtinRegexMessage = "";
    let proofConvertDirection: ProofConvertDirection =
        "traditional-to-simplified";
    let proofConvertPreviewRows: ProofConvertPreviewRow[] = [];
    let proofConvertSelectedIds = new Set<string>();
    let aiProofingScope: AiProofingScope = "current";
    let aiProofingRows: AiProofingRow[] = [];
    let aiProofingSelectedIds = new Set<string>();
    let aiProofingRunning = false;
    let aiProofingAbortRequested = false;
    let aiProofingView: "suggestions" | "approval" | "log" = "suggestions";
    let aiProofingLogs: string[] = [];
    let aiApprovalAppliedBatches: AiApprovalAppliedBatch[] = [];
    let proofMessage = "";

    // 内容检查状态
    let isCheckModeOn = true;
    let invalidSequenceIds = new Set<string>();
    let sequenceErrors: CheckItem[] = [];
    let wordCountErrors: CheckItem[] = [];
    let titleErrors: CheckItem[] = []; // 新增：空标题检查
    let checkCollapseState = { seq: false, title: false, word: false };
    let longPressTimer: any;
    let autoRefreshTimer: any;

    // 拖拽与坐标
    let findPanelPos = { x: 0, y: 0 };
    let checkPanelPos = { x: 0, y: 0 };
    let isDragging = false;
    let dragStart = { x: 0, y: 0 };
    let activeDragTarget = "find"; // 'find' or 'check'

    // Close Dialog State
    let showCloseDialog = false;
    let isDialogSaving = false;
    let lastGeneratedEpubPath = ""; // New state variable
    let openedFromLibrary = false;
    let txtEditorCloseAction: "exit" | "library" = "library";
    let libraryData: LibraryData | null = null;
    let aiProofingConfig: AiProofingConfig = { ...DEFAULT_AI_PROOFING };
    let aiProviders: AiProviderConfig[] = [];
    let aiProviderDraftId = "";
    let apiEditorOpen = false;
    let apiEditorMode: "new" | "edit" = "new";
    let apiEditorDraft: AiProviderConfig | null = null;
    let txtAiProofingConfig: TxtAiProofingConfig = {
        ...DEFAULT_TXT_AI_PROOFING,
    };
    let aiSettingsMessage = "";
    let isClosingEditorWindow = false;

    async function closeTxtEditorWindow() {
        if (isClosingEditorWindow) return;
        isClosingEditorWindow = true;
        localStorage.removeItem(CRASH_RECOVERY_KEY);
        if (txtEditorCloseAction === "exit") {
            await platform.invoke("exit_app");
            return;
        }
        if (!usesMultiWindow()) {
            // 同窗口模式下没有独立编辑器窗口可销毁：把自己的标签一并摘掉，
            // 再回到上一个标签（没有就回工具箱）
            const remaining = closeCurrentTab();
            // goto 走 SPA 导航：location.href 会整页重载，标签栏跟着闪一下，
            // 且 remaining.href 已含 base 前缀，再拼一次会把路径拼坏
            await goto(remaining?.href || `${base}/`);
            return;
        }
        if (openedFromLibrary) {
            await platform.getCurrentWindow().destroy();
            return;
        }
        window.location.href = `${base}/`;
    }

    function handleDialogSave() {
        isDialogSaving = true;
        saveFile()
            .then(async () => {
                await closeTxtEditorWindow();
            })
            .catch(() => {
                isDialogSaving = false;
            });
    }

    async function handleDialogDiscard() {
        await closeTxtEditorWindow();
    }

    function handleDialogCancel() {
        showCloseDialog = false;
    }

    function startDrag(e: MouseEvent, target: "find" | "check") {
        if (
            (e.target as HTMLElement).tagName === "INPUT" ||
            (e.target as HTMLElement).tagName === "BUTTON" ||
            (e.target as HTMLElement).classList.contains("err-tag")
        )
            return;
        isDragging = true;
        activeDragTarget = target;
        const currentPos = target === "find" ? findPanelPos : checkPanelPos;
        dragStart = {
            x: e.clientX - currentPos.x,
            y: e.clientY - currentPos.y,
        };
        window.addEventListener("mousemove", handleDrag);
        window.addEventListener("mouseup", stopDrag);
    }
    function handleDrag(e: MouseEvent) {
        if (!isDragging) return;
        const newPos = {
            x: e.clientX - dragStart.x,
            y: e.clientY - dragStart.y,
        };
        if (activeDragTarget === "find") findPanelPos = newPos;
        else checkPanelPos = newPos;
    }
    function stopDrag() {
        isDragging = false;
        window.removeEventListener("mousemove", handleDrag);
        window.removeEventListener("mouseup", stopDrag);
    }

    /**
     * 手机外壳会为省内存裁掉最久没访问的保活页。TXT 编辑器带着未保存的
     * 正文（isModified）时不许被裁 —— 裁掉等于用户逛两页回来，敲的字没了。
     * 桌面标签由用户手动关，这条登记在那儿没有副作用。
     */
    onMount(() => registerKeepAliveGuard(ownTabId, () => isModified));
    onDestroy(() => unregisterKeepAliveGuard(ownTabId));

    onMount(() => {
        console.log("App mounting...");
        window.addEventListener("error", (e) => {
            console.error("Global Error Caught:", e.message, e.error);
        });
        window.addEventListener("unhandledrejection", (e) => {
            console.error("Unhandled Promise Rejection:", e.reason);
        });

        let unlistenClose: any;
        let unlistenDragDrop: any;

        const init = async () => {
            const appWindow = platform.getCurrentWindow();
            const label = await platform.getCurrentWindowLabel();
            const initialFilePath =
                getUrlFileParam() ||
                (await platform.invoke<string | null>("get_launch_args"));
            if (initialFilePath) {
                localStorage.removeItem(CRASH_RECOVERY_KEY);
            }

            // 1. 窗口位置恢复（web 端拿不到窗口 label，跳过；桌面端 label 恒为字符串）
            if (label !== null) {
                const savedPos = localStorage.getItem(windowPosKey(label));
                if (savedPos) {
                    try {
                        const { x, y } = JSON.parse(savedPos);
                        await platform.setCurrentWindowPosition(x, y);
                    } catch (e) {}
                }

                // 监听移动并保存
                platform.onCurrentWindowMoved((pos) => {
                    try {
                        localStorage.setItem(
                            windowPosKey(label),
                            JSON.stringify(pos),
                        );
                    } catch (e) {}
                });
            }

            // Listen for restore request from EPUB window
            appWindow.listen("restore-main-window", async () => {
                console.log("Received restore-main-window event");
                await appWindow.show();
                await appWindow.setFocus();
            });

            // 监听系统文件拖放：将 txt/md/epub 直接拖到窗口即可打开
            try {
                unlistenDragDrop = await platform.onCurrentWindowFileDrop(
                    (paths) => {
                        if (paths.length === 0) return;
                        void openDroppedFile(paths);
                    },
                );
            } catch (e) {
                console.warn("注册拖放监听失败:", e);
            }

            // 2. 移动端检测
            //
            // 只看宽度会漏掉横屏手机（844 > 768）：CSS 那边已经按
            // data-tepub-layout="phone" 把侧栏改成浮层，这里不跟着关，
            // 页面一进来侧栏就盖住整个编辑区，看起来像「编辑器坏了」。
            if (window.innerWidth < 768 || isPhoneLayout()) {
                isMobile = true;
                showSidebar = false;
            }

            // 3. 读取设置
            const stored = localStorage.getItem(APP_SETTINGS_KEY);
            if (stored) {
                try {
                    let parsed = JSON.parse(stored);
                    appSettings = { ...DEFAULT_SETTINGS, ...parsed };

                    if (isLegacyLooseMetaRegex(appSettings.metaRegex)) {
                        appSettings.metaRegex = DEFAULT_META_VOLUME_REGEX;
                    }

                    // 核心初始化：确保 customRegexRules 存在并按照预期结构映射
                    if (
                        !appSettings.customRegexRules ||
                        !Array.isArray(appSettings.customRegexRules)
                    ) {
                        appSettings.customRegexRules = [
                            {
                                level: 1,
                                pattern:
                                    appSettings.metaRegex ||
                                    DEFAULT_META_VOLUME_REGEX,
                            },
                            {
                                level: 1,
                                pattern:
                                    appSettings.volRegex ||
                                    DEFAULT_SETTINGS.volRegex,
                            },
                            { level: 3, pattern: DEFAULT_META_BODY_REGEX },
                            {
                                level: 3,
                                pattern:
                                    appSettings.chapRegex ||
                                    DEFAULT_SETTINGS.chapRegex,
                            },
                        ].flatMap(normalizeTocRegexRules);
                    } else {
                        // 迁移：如果包含 type，无缝转换为 level
                        appSettings.customRegexRules =
                            appSettings.customRegexRules.flatMap(
                                normalizeTocRegexRules,
                            );
                    }
                    if (!appSettings.selectedStyleTemplateId) {
                        appSettings.selectedStyleTemplateId =
                            STYLE_TEMPLATE_BUILTIN_ID;
                    }
                } catch (e) {}
            }
            await loadSharedLibrarySettings();
            await loadImportedFonts();
            await loadStyleTemplates();
            if (appSettings.defaultEpubStyles?.["main.css"]?.trim()) {
                try {
                    const legacyMainCss =
                        appSettings.defaultEpubStyles["main.css"].trim();
                    const builtinTemplate =
                        await platform.invoke<StyleTemplateContent>(
                            "read_style_template",
                            {
                                id: STYLE_TEMPLATE_BUILTIN_ID,
                            },
                        );
                    if (builtinTemplate.main_css.trim() === legacyMainCss) {
                        await platform.invoke("restore_builtin_style_template");
                        await loadStyleTemplates();
                    }
                    appSettings.defaultEpubStyles = {
                        "main.css": "",
                        "font.css": "",
                    };
                    localStorage.setItem(
                        APP_SETTINGS_KEY,
                        JSON.stringify(appSettings),
                    );
                } catch (e) {
                    console.warn("清理旧默认样式缓存失败:", e);
                }
            }
            await applySelectedStyleTemplate(
                appSettings.selectedStyleTemplateId,
            );

            // 应用主题设置
            if (!Number.isFinite(Number(appSettings.wordCountMinThreshold))) {
                appSettings.wordCountMinThreshold =
                    DEFAULT_SETTINGS.wordCountMinThreshold;
            }
            if (!Number.isFinite(Number(appSettings.wordCountMaxThreshold))) {
                appSettings.wordCountMaxThreshold =
                    DEFAULT_SETTINGS.wordCountMaxThreshold;
            }
            if (
                appSettings.uiTheme !== "light" &&
                appSettings.uiTheme !== "dark" &&
                appSettings.uiTheme !== "system"
            )
                (appSettings as any).uiTheme = "system";
            applyTheme((appSettings as any).uiTheme);

            // 目录查找通过 onTocSearch 回调处理（见 Editor 组件绑定）

            // 4. 崩溃恢复逻辑
            const savedState = localStorage.getItem(CRASH_RECOVERY_KEY);
            if (savedState && !initialFilePath) {
                try {
                    const state = JSON.parse(savedState);
                    if (
                        state.filePath &&
                        state.filePath !== "请打开一本小说..."
                    ) {
                        filePath = state.filePath;
                        let diskContent = "";
                        try {
                            diskContent = await platform.invoke(
                                "read_text_file",
                                { path: filePath },
                            );
                        } catch (e) {
                            console.warn("File read fail:", e);
                        }

                        if (
                            state.isModified &&
                            state.content &&
                            state.content !== diskContent
                        ) {
                            fileContent = state.content;
                            isModified = true;
                        } else {
                            fileContent = diskContent;
                            isModified = false;
                            if (state.isModified)
                                localStorage.removeItem(CRASH_RECOVERY_KEY);
                        }

                        if (fileContent) {
                            await tick();
                            editorComponent?.resetDoc(fileContent);
                            await scanToc(fileContent);
                            epubMeta = extractMetadata(fileContent, filePath);
                            refreshEpubMetadata();
                            await updateMd5(fileContent);
                            loadAiProofingCache();
                            if (state.scrollLine) {
                                setTimeout(
                                    () =>
                                        editorComponent?.scrollToLine(
                                            state.scrollLine,
                                        ),
                                    200,
                                );
                            }
                        }
                    }
                } catch (e) {
                    console.error("Recovery failed:", e);
                    localStorage.removeItem(CRASH_RECOVERY_KEY);
                }
            }

            // 5. 文件关联启动 / 由书库子窗口传入的 ?file= 参数
            setTimeout(
                async () => {
                    if (initialFilePath) {
                        await openLocalFile(initialFilePath, true);
                    }
                    hasInitialized = true;
                },
                initialFilePath ? 0 : 500,
            );

            // 6. 关闭拦截
            await platform.setCurrentWindowTitle("TEpub-Editor-TXT");
            try {
                openedFromLibrary =
                    ownUrl.searchParams.get("fromLibrary") === "1";
                if (!libraryData) await loadSharedLibrarySettings();
                const action = loadGlobalAppSettings(
                    libraryData?.config || {},
                ).txtEditorCloseAction;
                if (action === "exit" || action === "library") {
                    txtEditorCloseAction = action;
                }
            } catch (_) {}
            unlistenClose = await platform.onCurrentWindowCloseRequested(
                async (event) => {
                    if (isClosingEditorWindow) return;
                    if (isModified) {
                        event.preventDefault();
                        showCloseDialog = true;
                    } else {
                        event.preventDefault();
                        await closeTxtEditorWindow();
                    }
                },
            );
        };

        init();

        // 监听全选事件。保活模式下多个编辑器页面同时挂着，这些事件是
        // 窗口级的全局广播，隐藏页面不能抢着执行
        const handleSelectAll = () => {
            if (isInHiddenView(document.activeElement)) return;
            if (!activeOnly()) return;
            editorComponent?.selectAll();
        };
        const handleContextMenuAction = (event: Event) => {
            if (!activeOnly()) return;
            const detail = (event as CustomEvent).detail || {};
            if (
                [
                    "make-chapter-title",
                    "make-volume-title",
                    "remove-title",
                ].includes(detail.action)
            ) {
                applyEditorLineTitleAction(detail.action, detail.context);
            }
        };
        window.addEventListener("editor-select-all", handleSelectAll);
        window.addEventListener("context-menu-action", handleContextMenuAction);

        return () => {
            if (unlistenClose) unlistenClose();
            if (unlistenDragDrop) unlistenDragDrop();
            window.removeEventListener("editor-select-all", handleSelectAll);
            window.removeEventListener(
                "context-menu-action",
                handleContextMenuAction,
            );
        };
    });

    // --- [4. 核心逻辑实现] ---

    async function updateMd5(content: string) {
        try {
            epubMeta.md5 = await platform.invoke("calculate_md5", { content });
        } catch (e) {}
    }

    function extractMetadata(content: string, path: string) {
        const meta = {
            title: "书名",
            creator: "作者",
            publisher: "",
            date: new Date().toISOString().split("T")[0],
            uuid: crypto.randomUUID(),
            md5: epubMeta.md5 || "",
            cover_path: epubMeta.cover_path || "",
            description: "",
            tags: [...epubMeta.tags],
            styles: { ...epubMeta.styles },
            assets: [...epubMeta.assets] as EpubAsset[],
        };

        // 默认书名
        const basename =
            path
                .split(/[\\/]/)
                .pop()
                ?.replace(/\.[^/.]+$/, "") || "未命名";
        meta.title = basename;

        try {
            const lines = content
                .split("\n")
                .map((l) => l.trim())
                .filter((l) => l.length > 0);
            if (lines.length > 0) {
                const firstLine = lines[0];
                const secondLine = lines.length > 1 ? lines[1] : "";

                // 规则 1: 书名号提取 《...》
                const bracketMatch = firstLine.match(/《([^》]+)》/);
                if (bracketMatch) {
                    meta.title = bracketMatch[1].trim();
                }
                // 规则 2: "书名：" 前缀
                else if (
                    firstLine.match(/^(?:书名|小说名|Title)[\s:：]+(.*)/i)
                ) {
                    meta.title = firstLine
                        .replace(/^(?:书名|小说名|Title)[\s:：]+/i, "")
                        .trim();
                }
                // 规则 3: 双行关联 (如果第二行是作者，第一行通常是书名)
                else if (
                    secondLine.match(/^(?:作者|Author|By)[\s:：~]*(.*)/i)
                ) {
                    meta.title = firstLine.trim();
                }
            }

            // 提取作者 (严格限制在前 2 行)
            const first2LinesForAuthor = lines.slice(0, 2).join("\n");
            const authorMatch = first2LinesForAuthor.match(
                /(?:^|\n)\s*(?:作者|Author|By)[\s:：~]*([^\n\r]+)/i,
            );
            if (authorMatch && authorMatch[1]) {
                meta.creator = authorMatch[1].trim();
            }

            // 规则 4: 书名兜底（前两行未识别出《》或书名：时）
            if (
                !meta.title ||
                meta.title === "书名" ||
                meta.title === meta.creator
            ) {
                meta.title = basename;
            }

            // 3. 简介 (更精准的正则：保留首行缩进)
            const descMatch = content.match(
                /(?:^|\n)[^\S\n]*(?:内容)?(?:简介|Intro|Description)[\t ]*[:：]?[\t ]*(?:\r?\n)?([\s\S]+?)(?=\n\s*(?:第[零一二三四五六七八九十百千万0-9]+[卷部章回|卷部]|Chapter\s*\d+)|$)/i,
            );
            if (descMatch && descMatch[1]) {
                const desc = descMatch[1].replace(/\s+$/, ""); // 仅修剪尾部空白
                if (desc.length > 0) {
                    meta.description =
                        desc.length > 3000
                            ? desc.substring(0, 3000) + "..."
                            : desc;
                }
            }
        } catch (e) {
            console.log("Metadata extract failed", e);
        }
        return meta;
    }

    function refreshEpubMetadata() {
        if (!fileContent) return;
        const fresh = extractMetadata(fileContent, filePath);

        // 如果文件内容已修改，或者当前仍是默认占位符，则更新主要字段
        const isTitleDefault = epubMeta.title === "书名" || !epubMeta.title;
        const isCreatorDefault =
            epubMeta.creator === "作者" || !epubMeta.creator;

        if (isModified || isTitleDefault) epubMeta.title = fresh.title;
        if (isModified || isCreatorDefault) epubMeta.creator = fresh.creator;
        if (isModified || !epubMeta.description)
            epubMeta.description = fresh.description;

        if (!epubMeta.styles["main.css"]) {
            epubMeta.styles = {
                ...epubMeta.styles,
                "main.css":
                    selectedStyleTemplateCss || getBuiltinStyleTemplateCss(),
            };
        }

        // UUID 保持不变除非为空
        if (!epubMeta.uuid) epubMeta.uuid = fresh.uuid;
        // 强制重新计算 MD5
        updateMd5(fileContent);
    }

    async function loadCoverPreview() {
        if (!epubMeta.cover_path) {
            if (coverPreviewUrl) {
                URL.revokeObjectURL(coverPreviewUrl);
                coverPreviewUrl = null;
            }
            return;
        }
        try {
            const normalizedPath = normalizeLocalPath(epubMeta.cover_path);
            if (normalizedPath !== epubMeta.cover_path) {
                epubMeta.cover_path = normalizedPath;
            }
            const data = await platform.invoke<number[]>("read_binary_file", {
                path: normalizedPath,
            });
            const ext = normalizedPath.split(".").pop()?.toLowerCase() || "jpg";
            const mimeMap: Record<string, string> = {
                jpg: "image/jpeg",
                jpeg: "image/jpeg",
                png: "image/png",
                webp: "image/webp",
                gif: "image/gif",
            };
            const mime = mimeMap[ext] || "image/jpeg";
            const blob = new Blob([new Uint8Array(data)], { type: mime });
            if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
            coverPreviewUrl = URL.createObjectURL(blob);
        } catch (e) {
            console.error("封面预览加载失败:", e);
            coverPreviewUrl = null;
        }
    }

    function normalizeLocalPath(path: string): string {
        if (!path || !path.startsWith("file://")) return path;
        try {
            const url = new URL(path);
            if (url.protocol !== "file:") return path;
            let pathname = decodeURIComponent(url.pathname || "");
            if (/^\/[A-Za-z]:/.test(pathname)) {
                pathname = pathname.slice(1);
            }
            return pathname || path;
        } catch {
            return path;
        }
    }

    function extractPickedPath(selection: string | string[]): string {
        const raw = Array.isArray(selection) ? selection[0] : selection;
        return normalizeLocalPath(raw);
    }

    function displayEpubTitle() {
        return epubMeta.title === "书名" ? t("书名") : epubMeta.title;
    }

    function displayEpubCreator() {
        return epubMeta.creator === "作者" ? t("作者") : epubMeta.creator;
    }

    async function pickLocalCover() {
        let selection: string | string[] | null = null;
        try {
            selection = await platform.openDialog({
                filters: [
                    {
                        name: "Image",
                        extensions: ["jpg", "png", "jpeg", "webp"],
                    },
                ],
            });
        } catch (e) {
            // web 端无原生文件选择器（openDialog 抛 PlatformUnsupportedError），
            // 桌面端选择器异常也在此兜底提示。
            coverSearchMessage = t("打开文件选择器失败：{error}", {
                error: e,
            });
            return;
        }
        if (!selection) return;
        epubMeta.cover_path = extractPickedPath(selection as string | string[]);
        coverSearchMessage = t("已使用本地封面");
        await loadCoverPreview();
    }

    async function applyRemoteCover(
        result: CoverSearchResult,
        automatic = false,
    ) {
        if (isCoverApplying) return;
        isCoverApplying = true;
        try {
            const localPath = await platform.invoke<string>(
                "download_cover_to_temp",
                {
                    imageUrl: result.image_url,
                    title: epubMeta.title || result.title || "cover",
                },
            );
            epubMeta.cover_path = localPath;
            await loadCoverPreview();
            coverSearchMessage = automatic
                ? t("已自动使用 {source} 封面", {
                      source: result.source,
                  })
                : t("已使用《{title}》封面", {
                      title: result.title || epubMeta.title,
                  });
            if (!automatic) {
                coverSearchResults = [];
            }
        } catch (e) {
            console.error("应用远程封面失败:", e);
            coverSearchMessage = automatic
                ? t("自动应用失败，可手动选择其他封面")
                : t("应用封面失败，请换一个结果或使用本地图片");
        } finally {
            isCoverApplying = false;
        }
    }

    async function searchCovers() {
        const title = epubMeta.title.trim();
        const author = epubMeta.creator.trim();
        if (!title || title === "书名") {
            coverSearchMessage = t("请先填写书名");
            return;
        }

        isCoverSearching = true;
        coverSearchMessage = t("正在搜索封面...");
        coverSearchResults = [];
        try {
            const results = await platform.invoke<CoverSearchResult[]>(
                "search_book_covers",
                { title, author },
            );
            coverSearchResults = results;
            if (!results.length) {
                coverSearchMessage = t("没有找到可用封面");
                return;
            }

            coverSearchMessage = t("找到 {count} 个封面", {
                count: results.length,
            });
        } catch (e) {
            coverSearchMessage = t("搜索封面失败：{error}", { error: e });
        } finally {
            isCoverSearching = false;
        }
    }

    async function openAdvancedEpubMetadata() {
        try {
            const existing = await platform.getWindowByLabel("epub-metadata");
            if (existing) {
                await existing.setFocus();
                return;
            }

            const win = await platform.createWebviewWindow(
                "epub-metadata",
                "/epub-metadata",
                {
                    title: t("高级选项"),
                    width: 540,
                    height: 620,
                    minWidth: 540,
                    minHeight: 620,
                    resizable: true,
                    decorations: true,
                    center: true,
                },
            );

            win.once("metadata-window-ready", async () => {
                await platform.emit("init-metadata", {
                    meta: {
                        publisher: epubMeta.publisher,
                        uuid: epubMeta.uuid,
                        md5: epubMeta.md5,
                        styles: { ...epubMeta.styles },
                        assets: [...epubMeta.assets],
                    },
                    custom: customMetadata,
                });
            });

            const unlisten = await platform.listen(
                "update-metadata",
                (event: any) => {
                    const { meta, custom } = event.payload;
                    epubMeta.publisher = meta.publisher;
                    epubMeta.uuid = meta.uuid;
                    epubMeta.md5 = meta.md5;
                    epubMeta.styles = {
                        ...epubMeta.styles,
                        ...(meta.styles || {}),
                    };
                    epubMeta.assets = [...(meta.assets || [])];
                    customMetadata = [...(custom || [])];
                },
            );

            win.once("tauri://destroyed", () => {
                unlisten();
            });
        } catch (e) {
            platform.message(t("打开高级选项失败: {error}", { error: e }), {
                kind: "error",
            });
        }
    }

    function saveStateToCache(line: number) {
        if (isLoadingFile) return;
        // 限制缓存大小，防止 localStorage 溢出
        const state = {
            filePath,
            isModified,
            scrollLine: line,
            content:
                isModified && fileContent.length < 3000000 ? fileContent : null,
        };
        localStorage.setItem(CRASH_RECOVERY_KEY, JSON.stringify(state));
    }

    async function openLocalFile(path: string, initialLaunch = false) {
        try {
            if (path) {
                // 检查是否是 EPUB 文件
                if (path.toLowerCase().endsWith(".epub")) {
                    const encodedPath = encodeURIComponent(path);
                    console.log("打开 EPUB 文件:", path);

                    if (initialLaunch) {
                        // Initial launch: Reuse the main window。
                        // 用 goto 而不是改 location.href：整页重载会把标签栏
                        // 和所有保活页面一起清掉
                        await platform.setCurrentWindowTitle(
                            "TEpub-Editor-EPUB",
                        );
                        await platform.setCurrentWindowSize(1200, 800);
                        await goto(`${base}/epub-editor?file=${encodedPath}`);
                        return;
                    }

                    try {
                        // 打开新窗口显示 EPUB 编辑器
                        // 确保路径正确编码
                        console.log("编码后路径:", encodedPath);

                        const epubWindow = await platform.createWebviewWindow(
                            "epub-editor-" + Date.now(),
                            `/epub-editor?file=${encodedPath}`,
                            {
                                title: "TEpub-Editor-EPUB",
                                width: 1200,
                                height: 740,
                                minWidth: 1200,
                                minHeight: 740,
                                dragDropEnabled: true,
                                center: true, // Center the window
                            },
                        );

                        // 这里的事件监听可能不触发，改为直接执行隐藏逻辑
                        // Logic: Close main window if it's empty
                        console.log(
                            "Checking if main window should hide (Immediate). Content length:",
                            fileContent ? fileContent.length : 0,
                        );

                        const current = platform.getCurrentWindow();
                        // 强制隐藏：只要不是在编辑已有的文件（通过内容是否为空判断），就隐藏
                        if (!fileContent || fileContent.trim().length === 0) {
                            console.log("Hiding main window...");
                            await current.hide();
                        } else {
                            console.log(
                                "Main window kept open. Content exists.",
                            );
                        }

                        // 无论隐藏与否，都监听错误
                        epubWindow.once("tauri://error", (e) => {
                            console.error("窗口创建失败:", e);
                            platform.message(
                                t("打开 EPUB 编辑器失败: {error}", {
                                    error: e,
                                }),
                                {
                                    title: t("错误"),
                                    kind: "error",
                                },
                            );
                        });

                        // 监听已销毁事件：当 EPUB 窗口关闭时，恢复主窗口显示
                        epubWindow.once("tauri://destroyed", async () => {
                            console.log(
                                "EPUB window destroyed, restoring main window...",
                            );
                            const current = platform.getCurrentWindow();
                            await current.show();
                            await current.setFocus();
                        });
                    } catch (e) {
                        console.error("EPUB 窗口打开错误:", e);
                        await platform.message(
                            t("打开 EPUB 编辑器失败: {error}", { error: e }),
                            {
                                title: t("错误"),
                                kind: "error",
                            },
                        );
                    }
                    return; // EPUB 文件处理完毕，直接返回
                }

                isLoading = true;
                isLoadingFile = true;
                filePath = path;
                fileContent = "";
                tocTree = [];
                flatToc = [];
                activeChapterId = "";
                await tick();
                editorComponent?.resetDoc("");

                // 读取原生文本并施加终极降维打击：强力规范化换行符！
                let rawContent = await platform.invoke<string>(
                    "read_text_file",
                    {
                        path: filePath,
                    },
                );
                let content = rawContent.replace(
                    /\r\n|\r|\u2028|\u2029/g,
                    "\n",
                );

                // 【终极排错大招】防巨型单行核武器：如果此文件的恶劣排版中包含超乎想象的巨龙行（>800字没有一个物理回车），
                // CodeMirror 会在拖拽选区或滚动时因为几何测算彻底超载，并导致 posAtCoordsInline 读出 null 空指针崩溃。
                // 解决方案：为所有超长异端长句智能注入真正的换行！
                content = content
                    .split("\n")
                    .map((line) => {
                        if (line.length > 800) {
                            // 遇到八百字不换行的“伪文字段落”，在句号/叹号/问号后（包裹着引号时也行），并且后面跟着空格或什么都没有的地方，强制斩断加回车
                            return line.replace(
                                /([。\.\!\?][”’」』]*)(?=\s|\S)/g,
                                "$1\n",
                            );
                        }
                        return line;
                    })
                    .join("\n");

                fileContent = content;

                // 提取元数据
                epubMeta = extractMetadata(content, path);
                customMetadata = []; // 重置自定义元数据
                refreshEpubMetadata();

                editorComponent?.resetDoc(content);
                isModified = false;
                await updateMd5(content);
                await scanToc(content);
                loadAiProofingCache();
                if (isCheckModeOn) runFullCheck();

                isLoading = false;
                localStorage.removeItem(CRASH_RECOVERY_KEY);
                setTimeout(() => {
                    isLoadingFile = false;
                }, 100);
            }
        } catch (e) {
            isLoading = false;
            console.error("Open file failed:", e);
            platform.message(t("打开文件失败: {error}", { error: e }), {
                kind: "error",
            });
        }
    }

    async function openDroppedFile(paths: string[]) {
        if (!paths || paths.length === 0) return;
        const firstSupported = paths.find((p) => /\.(txt|md|epub)$/i.test(p));
        if (!firstSupported) {
            await platform.message(t("仅支持拖入 TXT/MD/EPUB 文件"), {
                kind: "warning",
            });
            return;
        }
        await openLocalFile(firstSupported);
    }

    async function selectFile() {
        try {
            const selected = await platform.openDialog({
                multiple: false,
                filters: [
                    {
                        name: t("所有支持的文件"),
                        extensions: ["txt", "md", "epub"],
                    },
                    { name: t("文本文件"), extensions: ["txt", "md"] },
                    { name: t("EPUB 文件"), extensions: ["epub"] },
                ],
            });
            if (selected) {
                await openLocalFile(selected.toString());
            }
        } catch (e) {
            console.error("Select file failed:", e);
            toastError(t("打开文件失败：{error}", { error: e }));
        }
    }

    async function saveFile() {
        if (!fileContent || isSaving) return;
        isSaving = true;
        try {
            if (filePath.startsWith("请打开")) {
                const path = await platform.saveDialog({
                    filters: [{ name: "Text", extensions: ["txt"] }],
                });
                if (!path) {
                    isSaving = false;
                    return;
                }
                filePath = path;
            }
            // await writeTextFile(filePath, fileContent);
            await platform.invoke("save_text_file", {
                path: filePath,
                content: fileContent,
            });
            // 调用后端保存历史
            await platform
                .invoke("save_history", {
                    originalPath: filePath,
                    content: fileContent,
                })
                .catch(() => {});

            isModified = false;
            // Clear crash recovery on explicit save
            localStorage.removeItem(CRASH_RECOVERY_KEY);
            // saveStateToCache(0); // Optional: re-save cleanslate or just remove. Removing is safer.
            await updateMd5(fileContent);
            await scanToc(fileContent);
            // await platform.message("保存成功！"); // 移除弹窗，保持静默成功
        } catch (e) {
            await platform.message(
                t("保存失败: {error}\n请确保已授予“所有文件访问权限”", {
                    error: e,
                }),
                {
                    kind: "error",
                },
            );
        } finally {
            isSaving = false;
        }
    }

    // --- TOC 解析与同步 (含双向绑定) ---
    function manualTitleStorageKey() {
        if (!filePath || !/^[A-Za-z]:[\\/]|[\\/]/.test(filePath)) return "";
        return manualTitleOverridesKey(filePath);
    }

    function loadManualTitleOverrides() {
        const key = manualTitleStorageKey();
        if (!key) {
            manualTitleOverrides = {};
            return;
        }
        try {
            const parsed = JSON.parse(localStorage.getItem(key) || "{}");
            manualTitleOverrides = Object.fromEntries(
                Object.entries(parsed).flatMap(([lineKey, value]) => {
                    const line = Number(lineKey);
                    if (!Number.isInteger(line) || line < 1) return [];
                    if (
                        value === "Volume" ||
                        value === "Chapter" ||
                        value === "Ignore"
                    ) {
                        return [[lineKey, { kind: value, line, title: "" }]];
                    }
                    if (value && typeof value === "object") {
                        const entry =
                            value as Partial<ManualTitleOverrideEntry>;
                        if (
                            entry.kind !== "Volume" &&
                            entry.kind !== "Chapter" &&
                            entry.kind !== "Ignore"
                        ) {
                            return [];
                        }
                        const savedLine = Number(entry.line);
                        return [
                            [
                                lineKey,
                                {
                                    kind: entry.kind,
                                    line:
                                        Number.isInteger(savedLine) &&
                                        savedLine > 0
                                            ? savedLine
                                            : line,
                                    title:
                                        typeof entry.title === "string"
                                            ? entry.title
                                            : "",
                                    prevTitle:
                                        typeof entry.prevTitle === "string"
                                            ? entry.prevTitle
                                            : undefined,
                                    nextTitle:
                                        typeof entry.nextTitle === "string"
                                            ? entry.nextTitle
                                            : undefined,
                                },
                            ],
                        ];
                    }
                    return [];
                }),
            ) as Record<string, ManualTitleOverrideEntry>;
        } catch (_) {
            manualTitleOverrides = {};
        }
    }

    function saveManualTitleOverrides() {
        const key = manualTitleStorageKey();
        if (!key) return;
        const entries = Object.entries(manualTitleOverrides).filter(
            ([, value]) =>
                value?.kind === "Volume" ||
                value?.kind === "Chapter" ||
                value?.kind === "Ignore",
        );
        if (entries.length === 0) {
            localStorage.removeItem(key);
        } else {
            localStorage.setItem(
                key,
                JSON.stringify(Object.fromEntries(entries)),
            );
        }
    }

    function recomputeChapterWordCounts(text: string, chapters: RawChapter[]) {
        const lines = text.replace(/\r\n|\r|\u2028|\u2029/g, "\n").split("\n");
        const sorted = [...chapters].sort(
            (a, b) => a.line_number - b.line_number,
        );
        for (let i = 0; i < sorted.length; i += 1) {
            const start = Math.min(lines.length, sorted[i].line_number);
            const end = Math.max(
                start,
                Math.min(
                    lines.length,
                    (sorted[i + 1]?.line_number ?? lines.length + 1) - 1,
                ),
            );
            sorted[i].word_count = lines
                .slice(start, end)
                .reduce((sum, line) => sum + line.trim().length, 0);
        }
        return sorted;
    }

    function normalizeManualTitleText(text: string) {
        return text.trim().replace(/\s+/g, " ");
    }

    function findManualTitleLineInRange(
        lines: string[],
        title: string,
        startLine: number,
        endLine: number,
    ) {
        const wanted = normalizeManualTitleText(title);
        if (!wanted) return null;
        const start = Math.max(1, Math.min(lines.length, startLine));
        const end = Math.max(start, Math.min(lines.length, endLine));
        for (let lineNumber = start; lineNumber <= end; lineNumber += 1) {
            if (
                normalizeManualTitleText(lines[lineNumber - 1] || "") === wanted
            ) {
                return lineNumber;
            }
        }
        return null;
    }

    function findManualTitleAnchorLine(
        chapters: RawChapter[],
        lines: string[],
        title: string | undefined,
        fallbackLine: number,
        side: "prev" | "next",
    ) {
        const wanted = normalizeManualTitleText(title || "");
        if (!wanted) return null;
        const chapterLines = chapters
            .filter(
                (chapter) => normalizeManualTitleText(chapter.title) === wanted,
            )
            .map((chapter) => chapter.line_number);
        const textLines = lines
            .map((line, index) => ({ lineNumber: index + 1, text: line }))
            .filter((line) => normalizeManualTitleText(line.text) === wanted)
            .map((line) => line.lineNumber);
        const candidates = [...new Set([...chapterLines, ...textLines])]
            .filter(
                (lineNumber) => lineNumber >= 1 && lineNumber <= lines.length,
            )
            .sort((a, b) => a - b);
        if (candidates.length === 0) return null;

        const directional = candidates.filter((lineNumber) =>
            side === "prev"
                ? lineNumber < fallbackLine
                : lineNumber > fallbackLine,
        );
        const pool = directional.length > 0 ? directional : candidates;
        return pool.reduce((best, lineNumber) =>
            Math.abs(lineNumber - fallbackLine) < Math.abs(best - fallbackLine)
                ? lineNumber
                : best,
        );
    }

    function resolveManualTitleOverrideLine(
        entry: ManualTitleOverrideEntry,
        lines: string[],
        chapters: RawChapter[],
    ) {
        const originalLine = Number.isInteger(entry.line) ? entry.line : 0;
        if (lines.length === 0) return null;
        const referenceLine = Math.max(
            1,
            Math.min(lines.length, originalLine || 1),
        );
        const savedTitle = normalizeManualTitleText(entry.title);
        if (!savedTitle) return referenceLine;

        if (
            originalLine >= 1 &&
            originalLine <= lines.length &&
            normalizeManualTitleText(lines[originalLine - 1] || "") ===
                savedTitle
        ) {
            return originalLine;
        }

        const prevLine = findManualTitleAnchorLine(
            chapters,
            lines,
            entry.prevTitle,
            referenceLine,
            "prev",
        );
        const nextLine = findManualTitleAnchorLine(
            chapters,
            lines,
            entry.nextTitle,
            referenceLine,
            "next",
        );
        if (prevLine === null || nextLine === null || prevLine < nextLine) {
            const rangeLine = findManualTitleLineInRange(
                lines,
                entry.title,
                prevLine === null ? 1 : prevLine + 1,
                nextLine === null ? lines.length : nextLine - 1,
            );
            if (rangeLine !== null) return rangeLine;
        }

        const nearbyLine = findManualTitleLineInRange(
            lines,
            entry.title,
            referenceLine - 80,
            referenceLine + 80,
        );
        if (nearbyLine !== null) return nearbyLine;

        return findManualTitleLineInRange(lines, entry.title, 1, lines.length);
    }

    function getResolvedManualTitleOverrideMap(
        text: string,
        chapters: RawChapter[],
    ) {
        const lines = text.replace(/\r\n|\r|\u2028|\u2029/g, "\n").split("\n");
        const resolved = new Map<number, ManualTitleOverrideEntry>();
        for (const entry of Object.values(manualTitleOverrides)) {
            const lineNumber = resolveManualTitleOverrideLine(
                entry,
                lines,
                chapters,
            );
            if (lineNumber === null) continue;
            resolved.set(lineNumber, { ...entry, line: lineNumber });
        }
        return resolved;
    }

    function mergeManualTitleOverrides(text: string, chapters: RawChapter[]) {
        const lines = text.replace(/\r\n|\r|\u2028|\u2029/g, "\n").split("\n");
        const byLine = new Map<number, RawChapter>();
        const resolvedOverrides = getResolvedManualTitleOverrideMap(
            text,
            chapters,
        );

        for (const chapter of chapters) {
            const override = resolvedOverrides.get(chapter.line_number);
            if (override?.kind === "Ignore") continue;
            if (override?.kind === "Volume" || override?.kind === "Chapter")
                continue;
            byLine.set(chapter.line_number, chapter);
        }

        for (const [lineNumber, override] of resolvedOverrides) {
            if (override.kind !== "Volume" && override.kind !== "Chapter")
                continue;
            const title = lines[lineNumber - 1]?.trim();
            if (!title) continue;
            byLine.set(lineNumber, {
                title,
                line_number: lineNumber,
                level: override.kind === "Volume" ? 1 : 3,
                is_meta: false,
                word_count: 0,
            });
        }

        return recomputeChapterWordCounts(text, [...byLine.values()]);
    }

    async function scanToc(textOverride?: string) {
        const text = textOverride ?? fileContent;
        if (!text) return;
        try {
            // 调用 Rust 正则扫描
            loadManualTitleOverrides();
            const rawList = await platform.invoke<RawChapter[]>(
                "scan_chapters",
                {
                    content: text,
                    rules: appSettings.customRegexRules,
                },
            );
            const resolvedManualOverrides = getResolvedManualTitleOverrideMap(
                text,
                rawList,
            );
            const tocItems = mergeManualTitleOverrides(text, rawList).filter(
                (item) => {
                    const override = resolvedManualOverrides.get(
                        item.line_number,
                    );
                    return (
                        override?.kind === "Volume" ||
                        override?.kind === "Chapter" ||
                        isLikelyTocTitle(item.title, item.level)
                    );
                },
            );

            const tree: TocNode[] = [];
            flatToc = [];
            let uid = 0;
            let parentStack: TocNode[] = [];

            // 构建嵌套树
            for (const item of tocItems) {
                // Determine legacy type for UI styling backward compatibility
                const computedType = item.is_meta
                    ? "Meta"
                    : item.level === 1
                      ? "Volume"
                      : "Chapter";

                const node: TocNode = {
                    id: `n-${uid++}`,
                    title: item.title,
                    line_number: item.line_number,
                    type: computedType,
                    word_count: item.word_count,
                    children: [],
                    expanded:
                        computedType === "Volume"
                            ? !userCollapsedVolumeKeys.has(
                                  `${item.line_number}:${item.title}`,
                              )
                            : true,
                };

                const flatNode: FlatNode = {
                    id: node.id,
                    line: node.line_number,
                    title: node.title,
                    type: computedType,
                    word_count: node.word_count,
                };

                // Remove parents that are closed by this node
                while (parentStack.length > 0) {
                    let top = parentStack[parentStack.length - 1];
                    // If the parent is not Meta, and its level is STRICTLY smaller, it IS a valid parent.
                    // Wait, our level is 1..5. Smaller number = higher level (like h1).
                    // So valid parent must have level < item.level.
                    // Example: Volume is level 1. Chapter is level 3. Parent (1) < Node (3).
                    // If we encounter another Level 1, we pop the previous Level 1 because 1 is not < 1.
                    if (
                        top.level !== undefined &&
                        top.level < item.level &&
                        top.type !== "Meta"
                    ) {
                        break;
                    }
                    if (top.type === "Volume" && item.level > 1) {
                        break; // Fallback for safely catching missing level property in old node trees
                    }
                    parentStack.pop();
                }

                if (parentStack.length > 0) {
                    let parent = parentStack[parentStack.length - 1];
                    // Only volume nodes act as parents in the tree representation
                    node.parentId = parent.id;
                    parent.children.push(node);
                    flatNode.parentId = parent.id;
                } else {
                    tree.push(node);
                }

                // Add non-meta elements to stack using dynamic levels
                (node as any).level = item.level;
                parentStack.push(node);
                flatToc.push(flatNode);
            }
            flatToc = [...flatToc];
            tocTree = tree;

            // 更新统计
            let v = 0,
                c = 0;
            tocTree.forEach((n) => {
                if (n.type === "Volume") {
                    v++;
                    c += n.children.length;
                } else if (n.type === "Chapter") c++;
            });
            stats = { volumes: v, chapters: c };

            if (isCheckModeOn) runFullCheck();
        } catch (e) {}
    }
    let saveCacheTimer: ReturnType<typeof setTimeout> | null = null;

    let lastNavChapterId: string | null = null; // 导航锁定的章节ID
    let lastNavLine: number = 0; // 导航锁定章节的行号
    let navProtectUntil = 0;

    function findViewportChapter(state: {
        top: number;
        bottom: number;
        isAtBottom: boolean;
    }) {
        let beforeTop: FlatNode | null = null;
        let beforeBottom: FlatNode | null = null;

        for (const node of flatToc) {
            if (node.line <= state.top) beforeTop = node;
            if (node.line <= state.bottom) beforeBottom = node;
            if (node.line > state.bottom) break;
        }

        return state.isAtBottom
            ? beforeBottom || beforeTop
            : beforeTop || beforeBottom;
    }

    // 编辑器滚动时触发：高亮侧边栏
    async function handleScroll(state: {
        top: number;
        bottom: number;
        isAtBottom: boolean;
    }) {
        // 防抖: 每2秒最多保存一次状态到 localStorage（只保存 top 行号）
        if (!saveCacheTimer) {
            saveCacheTimer = setTimeout(() => {
                saveCacheTimer = null;
                saveStateToCache(state.top);
            }, 2000);
        }
        if (flatToc.length === 0) return;
        if (isNavigating) return; // 正在手动跳转，忽略滚动监听
        if (lastNavChapterId && Date.now() < navProtectUntil) {
            const navLineVisible =
                state.top <= lastNavLine && lastNavLine <= state.bottom;
            const navLineNearTop = Math.abs(state.top - lastNavLine) <= 12;
            if (navLineVisible || navLineNearTop) {
                if (activeChapterId !== lastNavChapterId) {
                    activeChapterId = lastNavChapterId;
                }
                return;
            }
        }

        // 默认高亮视口顶部所在章节。
        // 但如果已经滚到了文档绝对底部，则高亮视口最下方的章节
        // 这样可以完美解决最后几章很短导致无法滚动到顶部时的高亮错位问题
        const found = findViewportChapter(state);

        if (found && found.id !== activeChapterId) {
            activeChapterId = found.id;
            if (found.id === lastNavChapterId) {
                lastNavChapterId = null;
                navProtectUntil = 0;
            }

            // 如果是卷内章节，确保父卷展开
            if (found.parentId) {
                const p = tocTree.find((n) => n.id === found!.parentId);
                if (
                    p &&
                    !p.expanded &&
                    !userCollapsedVolumeKeys.has(getVolumeCollapseKey(p))
                ) {
                    p.expanded = true;
                    tocTree = tocTree.map((n) => ({ ...n }));
                    await tick();
                }
            }

            // 侧边栏自动滚动
            await tick();
            const el = document.getElementById(`toc-${activeChapterId}`);
            const tocList = document.querySelector(".toc-list");
            if (el && tocList) {
                const elRect = el.getBoundingClientRect();
                const listRect = tocList.getBoundingClientRect();
                // 仅当目标不在可视区域的中心时才微调滚动，避免频繁触发 reflow 抖动
                if (
                    elRect.top < listRect.top + 50 ||
                    elRect.bottom > listRect.bottom - 50
                ) {
                    const scrollAmount =
                        elRect.top -
                        listRect.top -
                        listRect.height / 2 +
                        elRect.height / 2;
                    tocList.scrollBy({ top: scrollAmount, behavior: "smooth" });
                }
            }
        }
    }

    // 处理选择时的目录同步
    async function handleSelectionChange(line: number) {
        if (isNavigating) return;
        handleScroll({ top: line, bottom: line, isAtBottom: false });
    }

    function buildManualTitleOverrideEntry(
        kind: ManualTitleKind,
        line: { number: number; text: string },
    ) {
        const prev = [...flatToc]
            .reverse()
            .find((node) => node.line < line.number);
        const next = flatToc.find((node) => node.line > line.number);
        return {
            kind,
            line: line.number,
            title: line.text.trim(),
            prevTitle: prev?.title,
            nextTitle: next?.title,
        };
    }

    async function applyEditorLineTitleAction(action: string, context: any) {
        if (!editorComponent || !context) return;
        const line = editorComponent.getLineAtClientPos(
            Number(context.clientX),
            Number(context.clientY),
        );
        if (!line) return;

        if (action === "make-volume-title") {
            manualTitleOverrides[String(line.number)] =
                buildManualTitleOverrideEntry("Volume", line);
        } else if (action === "make-chapter-title") {
            manualTitleOverrides[String(line.number)] =
                buildManualTitleOverrideEntry("Chapter", line);
        } else if (action === "remove-title") {
            manualTitleOverrides[String(line.number)] =
                buildManualTitleOverrideEntry("Ignore", line);
        } else {
            return;
        }

        saveManualTitleOverrides();
        await tick();
        await scanToc();
    }
    // 统一处理章节跳转点击
    function handleChapterClick(id: string, line: number) {
        console.log("handleChapterClick", id, line);

        // 1. 清理旧定时器
        if (scrollTimeout) {
            clearTimeout(scrollTimeout);
            scrollTimeout = null;
        }

        // 2. 开启导航锁
        isNavigating = true;

        // 3. 立即更新高亮 + 设置导航锁定目标
        activeChapterId = id;
        lastNavChapterId = id;
        lastNavLine = line;
        navProtectUntil = Date.now() + 2500;

        // 4. 执行滚动
        if (editorComponent) {
            editorComponent.scrollToLine(line, true);
        } else {
            console.error("Editor component not ready");
        }

        // 5. 手动滚动侧边栏（因为 handleScroll 被锁住了）
        requestAnimationFrame(() => {
            const el = document.getElementById(`toc-${id}`);
            if (el) {
                el.scrollIntoView({ behavior: "smooth", block: "center" });
            }
        });

        // 6. 解锁导航锁（handleScroll 会通过 lastNavChapterId 继续保护高亮）
        scrollTimeout = setTimeout(() => {
            isNavigating = false;
            scrollTimeout = null;
        }, 1200);
    }

    // --- 检查逻辑 ---
    function toggleCheckMode() {
        isCheckModeOn = !isCheckModeOn;
        if (isCheckModeOn) {
            scanToc();
            runFullCheck();
        } else {
            invalidSequenceIds = new Set();
            tocTree = [...tocTree];
        }
    }

    function openProofCheckPanel() {
        closeAllPanels();
        showProofPanel = true;
        proofActiveTab = "check";
        isCheckModeOn = true;
        scanToc();
        runFullCheck();
    }

    function normalizeWordCheckSettings() {
        let min = Number(appSettings.wordCountMinThreshold);
        let max = Number(appSettings.wordCountMaxThreshold);
        if (!Number.isFinite(min) || min < 0)
            min = DEFAULT_SETTINGS.wordCountMinThreshold;
        if (!Number.isFinite(max) || max < 0)
            max = DEFAULT_SETTINGS.wordCountMaxThreshold;
        appSettings.wordCountMinThreshold = Math.floor(min);
        appSettings.wordCountMaxThreshold = Math.floor(max);
        localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify(appSettings));
        runFullCheck();
    }

    function startLongPress(e: Event) {
        if (isMobile) {
            e.preventDefault();
            (document.activeElement as HTMLElement)?.blur();
        }
        longPressTimer = setTimeout(() => {
            openProofCheckPanel();
            runFullCheck();
        }, 600);
    }

    // PC 端鼠标长按支持
    function handleMouseDown() {
        longPressTimer = setTimeout(() => {
            openProofCheckPanel();
            runFullCheck();
        }, 600);
    }

    // 中文数字转阿拉伯数字
    function chineseToNum(cn: string): number {
        const charMap: Record<string, number> = {
            零: 0,
            〇: 0,
            一: 1,
            二: 2,
            两: 2,
            三: 3,
            四: 4,
            五: 5,
            六: 6,
            七: 7,
            八: 8,
            九: 9,
            十: 10,
            百: 100,
            千: 1000,
            万: 10000,
        };
        let result = 0,
            current = 0;
        for (const c of cn) {
            const v = charMap[c];
            if (v === undefined) return -1;
            if (v >= 10) {
                if (current === 0) current = 1;
                if (v === 10000) {
                    result = (result + current) * v;
                    current = 0;
                } else {
                    current *= v;
                    result += current;
                    current = 0;
                }
            } else {
                current = current * 10 + v;
            }
        }
        return result + current;
    }

    // 从标题中提取章节序号，优先匹配"第X章/回/节"格式
    function extractChapterNum(title: string): number {
        // 1. 优先匹配 "第X章/回/节" 格式（支持中文数字和阿拉伯数字）
        const m = title.match(
            /第\s*([0-9零一二三四五六七八九十百千万〇两]+)\s*[章回节]/,
        );
        if (m) {
            const raw = m[1];
            // 纯阿拉伯数字
            if (/^\d+$/.test(raw)) return parseInt(raw);
            // 中文数字
            return chineseToNum(raw);
        }

        // 2. 支持克系/玄幻常见等级标题："序列 8：小丑"、"序列八 小丑"。
        // 必须在序号后结束或出现分隔符，避免把正文 "序列8时..." 当标题序号。
        const seq = title.match(
            /^序列\s*([0-9零一二三四五六七八九十百千万〇两]+)(?=\s|[:：、.．\-—]|$)/,
        );
        if (seq) {
            const raw = seq[1];
            if (/^\d+$/.test(raw)) return parseInt(raw);
            return chineseToNum(raw);
        }

        // 3. 降级：标题以纯数字开头（如 "101 黑暗"）
        const m2 = title.match(/^(\d+)/);
        if (m2) return parseInt(m2[1]);
        return -1;
    }

    function runFullCheck() {
        sequenceErrors = [];
        wordCountErrors = [];
        titleErrors = [];
        invalidSequenceIds.clear();
        let lastNum = -1;
        for (const node of flatToc) {
            if (node.type === "Chapter") {
                const num = extractChapterNum(node.title);
                if (num !== -1) {
                    if (lastNum !== -1 && num !== lastNum + 1) {
                        invalidSequenceIds.add(node.id);
                        sequenceErrors.push({
                            id: node.id,
                            title: node.title,
                            line: node.line,
                            msg: `(${lastNum}-${num})`,
                            val: num,
                        });
                    }
                    lastNum = num;
                }

                // 空标题检查: 仅包含数字、序号，没有具体内容
                if (
                    /^第\s*[0-9零一二三四五六七八九十百千万]+\s*[章卷回节]\s*$/.test(
                        node.title.trim(),
                    ) ||
                    /^序列\s*[0-9零一二三四五六七八九十百千万〇两]+\s*$/.test(
                        node.title.trim(),
                    ) ||
                    /^\d+$/.test(node.title.trim())
                ) {
                    titleErrors.push({
                        id: node.id,
                        title: node.title,
                        line: node.line,
                        msg: t("无标题"),
                        val: 0,
                    });
                }

                if (
                    node.word_count < appSettings.wordCountMinThreshold ||
                    node.word_count > appSettings.wordCountMaxThreshold
                ) {
                    wordCountErrors.push({
                        id: node.id,
                        title: node.title,
                        line: node.line,
                        msg:
                            node.word_count < appSettings.wordCountMinThreshold
                                ? t("低于 {count}", {
                                      count: appSettings.wordCountMinThreshold,
                                  })
                                : t("高于 {count}", {
                                      count: appSettings.wordCountMaxThreshold,
                                  }),
                        val: node.word_count,
                    });
                }
            } else if (node.type === "Volume") {
                // 新卷开始，重置序号计数
                lastNum = -1;
            }
        }
        // 换新引用触发更新（invalidSequenceIds 穿 runes prop，原地 add/clear 不会被感知）
        invalidSequenceIds = new Set(invalidSequenceIds);
        tocTree = [...tocTree]; // 触发 Svelte 更新
    }

    // --- 查找替换逻辑 ---
    async function findNext() {
        if (!allMatches || allMatches.length === 0) await performFind();
        if (allMatches && allMatches.length > 0) {
            currentMatchIndex = (currentMatchIndex + 1) % allMatches.length;
            replaceMsg = t("第 {current}/{total} 处", {
                current: currentMatchIndex + 1,
                total: allMatches.length,
            });
            editorComponent.selectMatch(
                allMatches[currentMatchIndex].line,
                allMatches[currentMatchIndex].start_char,
                allMatches[currentMatchIndex].end_char,
            );
        }
    }

    async function findPrev() {
        if (!allMatches || allMatches.length === 0) await performFind();
        if (allMatches && allMatches.length > 0) {
            currentMatchIndex =
                (currentMatchIndex - 1 + allMatches.length) % allMatches.length;
            replaceMsg = t("第 {current}/{total} 处", {
                current: currentMatchIndex + 1,
                total: allMatches.length,
            });
            editorComponent.selectMatch(
                allMatches[currentMatchIndex].line,
                allMatches[currentMatchIndex].start_char,
                allMatches[currentMatchIndex].end_char,
            );
        }
    }

    async function performFind() {
        if (!fileContent || !findPattern) return;
        try {
            const res = await platform.invoke<SearchResult>("advanced_search", {
                content: fileContent,
                pattern: findPattern,
                isRegex,
            });
            if (res.found) {
                allMatches = res.matches;
                currentMatchIndex = 0;
                replaceMsg = t("第 {current}/{total} 处", {
                    current: 1,
                    total: res.count,
                });
                editorComponent.selectMatch(
                    allMatches[0].line,
                    allMatches[0].start_char,
                    allMatches[0].end_char,
                );
            } else {
                allMatches = [];
                replaceMsg = t("未找到");
            }
        } catch (e) {
            replaceMsg = t("正则错误");
        }
    }

    async function performReplaceAll() {
        if (!fileContent || !findPattern) return;
        const confirmed = await platform.ask(
            t("确定执行全书替换吗？此操作无法撤销。"),
            {
                kind: "warning",
            },
        );
        if (!confirmed) return;

        try {
            const res = await platform.invoke<string>("advanced_replace", {
                content: fileContent,
                pattern: findPattern,
                replacement: replacePattern,
                isRegex,
            });
            fileContent = res;
            editorComponent.resetDoc(res);
            replaceMsg = t("替换完成");
            allMatches = [];
        } catch (e) {
            replaceMsg = t("替换失败");
            toastError(t("替换失败：{error}", { error: e }));
        }
    }

    // --- EPUB 导出 ---
    async function generateEpub() {
        if (!fileContent) return;

        // 必填项检查 (仅书名如果不填会无法生成有效OPF，其他可选)
        if (!epubMeta.title || epubMeta.title.trim() === "") {
            // 尝试使用文件名作为默认书名
            const basename =
                filePath
                    .split(/[\\/]/)
                    .pop()
                    ?.replace(/\.[^/.]+$/, "") || t("未命名书籍");
            epubMeta.title = basename;
        }
        if (!epubMeta.uuid) epubMeta.uuid = crypto.randomUUID();
        // MD5 应该在文件加载时已计算，防卫性保留
        if (!epubMeta.md5) await updateMd5(fileContent);

        coverSearchResults = [];
        epubGenerationStatus = "generating";
        isLoading = true;
        try {
            const savePath = await platform.saveDialog({
                filters: [{ name: "EPUB", extensions: ["epub"] }],
                defaultPath: epubMeta.title + ".epub",
            });
            if (!savePath) {
                isLoading = false;
                epubGenerationStatus = "idle";
                return;
            }

            let chapters = await platform.invoke<RawChapter[]>(
                "scan_chapters",
                {
                    content: fileContent,
                    rules: appSettings.customRegexRules,
                },
            );
            loadManualTitleOverrides();
            const resolvedManualOverrides = getResolvedManualTitleOverrideMap(
                fileContent,
                chapters,
            );
            chapters = mergeManualTitleOverrides(fileContent, chapters).filter(
                (chapter) => {
                    const override = resolvedManualOverrides.get(
                        chapter.line_number,
                    );
                    return (
                        override?.kind === "Volume" ||
                        override?.kind === "Chapter" ||
                        isLikelyTocTitle(chapter.title, chapter.level)
                    );
                },
            );

            // 智能清洗
            const cleanRegex =
                /^(\s*(?:第[零一二三四五六七八九十百千万0-9]+[卷部章回]|Chapter\s*\d+|楔子|序[章言]?))\s*[:：]\s*/;
            chapters = chapters.map((c) => {
                c.title = c.title.replace(cleanRegex, "$1 ");
                return c;
            });

            await platform.invoke("export_epub", {
                savePath,
                content: fileContent,
                chapters,
                metadata: {
                    title: epubMeta.title,
                    creator: epubMeta.creator,
                    publisher: epubMeta.publisher,
                    date: epubMeta.date,
                    uuid: epubMeta.uuid,
                    md5: epubMeta.md5,
                    cover_path: epubMeta.cover_path,
                    description: epubMeta.description,
                    tags: epubMeta.tags,
                    main_css: epubMeta.styles["main.css"],
                    font_css: epubMeta.styles["font.css"],
                    subset_fonts: !!appSettings.subsetFonts,
                    assets: epubMeta.assets,
                    ...Object.fromEntries(
                        customMetadata.map((m) => [m.key, m.value]),
                    ),
                },
            });
            // 制作成功：设置状态为成功，在UI上显示操作按钮
            epubGenerationStatus = "success";

            // 保存此时的路径供按钮使用
            // (We can assume 'savePath' is available, but we need to store it in a state variable
            // if we want the button in HTML to access it easily?
            // actually 'savePath' is local. Let's create a module-level variable or just use the closure if we were inline.
            // Let's add a state variable `lastGeneratedEpubPath`.
            lastGeneratedEpubPath = savePath;
        } catch (e) {
            // 失败时显示错误并重置状态
            await platform.message(t("制作失败: {error}", { error: e }), {
                kind: "error",
            });
            epubGenerationStatus = "idle";
        } finally {
            isLoading = false;
        }
    }

    async function openGeneratedEpubInEditor() {
        if (!lastGeneratedEpubPath) return;
        await openLocalFile(lastGeneratedEpubPath);
    }

    async function revealGeneratedEpub() {
        if (!lastGeneratedEpubPath) return;
        try {
            await platform.revealPath(lastGeneratedEpubPath);
        } catch (e) {
            await platform.message(
                t("打开文件位置失败: {error}", { error: e }),
                { kind: "error" },
            );
        }
    }

    async function confirmRestore() {
        if (!restoreTargetSnapshot) return;

        try {
            // 1. 先保存当前版本为新历史
            if (filePath && fileContent) {
                await platform.invoke("save_history", {
                    originalPath: filePath,
                    content: fileContent,
                });
            }

            // 2. 执行回退
            fileContent = await platform.invoke("read_text_file", {
                path: restoreTargetSnapshot.path,
            });
            editorComponent.resetDoc(fileContent);

            // 3. 关闭所有弹窗并重新扫描目录
            showRestoreConfirm = false;
            closeAllPanels();
            await scanToc();
        } catch (e) {
            await platform.message(t("回退失败: {error}", { error: e }), {
                kind: "error",
            });
        }
    }

    function applyTheme(theme: string) {
        const normalized =
            theme === "modern" || theme === "classic" ? "light" : theme;
        applyGlobalTheme(
            normalized === "dark" || normalized === "light"
                ? normalized
                : "system",
        );
    }

    function closeAllPanels() {
        showSettingsPanel = false;
        showEpubModal = false;
        showCheckPanel = false;
        showProofPanel = false;
        showHistoryPanel = false;
    }

    function toggleProofPanel() {
        if (showProofPanel) {
            showProofPanel = false;
            return;
        }
        closeAllPanels();
        showProofPanel = true;
    }

    // ===== 工具栏回调（EditorToolbar 纯展示，逻辑与 editorComponent 转发均留在页面） =====
    function openEpubModal() {
        closeAllPanels();
        refreshEpubMetadata();
        showEpubModal = true;
        // 重置EPUB制作状态
        epubGenerationStatus = "idle";
        coverSearchResults = [];
        coverSearchMessage = "";
        loadCoverPreview();
    }

    function openSearchPanel() {
        closeAllPanels();
        if (editorComponent) {
            editorComponent.openSearchWindow();
        }
    }

    function openSettingsPanel() {
        showSettingsPanel = true;
        showEpubModal = false;
        showHistoryPanel = false;
    }
</script>

<!-- 这里原来塞了第二个 <meta name="viewport">（maximum-scale=1, user-scalable=no）。
     keep-alive 宿主不会卸载本页，那个 meta 会一直留在 document 里，
     等于「进过一次 TXT 编辑器就永久禁止双指缩放」。视口统一由 src/app.html 管。 -->

<!-- <ContextMenu /> -->
<!-- Removed duplicate at top -->

<Toast />

<main class="app-container" on:contextmenu|preventDefault>
    <EditorToolbar
        {isModified}
        onSelectFile={selectFile}
        onSaveFile={saveFile}
        onUndo={() => editorComponent.triggerUndo()}
        onRedo={() => editorComponent.triggerRedo()}
        onToggleSidebar={() => (showSidebar = !showSidebar)}
        onOpenEpubModal={openEpubModal}
        onOpenSearch={openSearchPanel}
        onToggleProof={toggleProofPanel}
        onOpenSettings={openSettingsPanel}
    />

    <div class="main-body">
        {#if showSidebar && isMobile}
            <div
                role="presentation"
                class="sidebar-mask"
                on:click={() => (showSidebar = false)}
            ></div>
        {/if}

        {#if showSidebar}
            <ChapterSidebar
                {stats}
                {tocTree}
                {activeChapterId}
                {invalidSequenceIds}
                checkActive={isCheckModeOn ||
                    (showProofPanel && proofActiveTab === "check")}
                onToggleAllVolumes={toggleAllVolumes}
                onOpenProofCheck={openProofCheckPanel}
                onToggleVolume={toggleVolumeNode}
                onChapterClick={handleChapterClick}
            />
        {/if}

        <section class="editor-wrapper">
            {#if isLoading}<div class="loading">加载中...</div>{/if}
            <Editor
                bind:this={editorComponent}
                doc={fileContent}
                titleLines={flatToc.map((n) => n.line)}
                onChange={(v) => {
                    fileContent = v;
                    isModified = true;
                    // Debounced TOC Sync
                    clearTimeout(autoRefreshTimer);
                    autoRefreshTimer = setTimeout(() => scanToc(v), 200);
                }}
                onScroll={handleScroll}
                onSelectionChange={handleSelectionChange}
                wordWrap={appSettings.wordWrap}
                showWhitespace={appSettings.showWhitespace}
                showLineBreaks={appSettings.showLineBreaks}
                onTocSearch={handleTocSearch}
            />
        </section>

        {#if showProofPanel}
            <aside class="proof-panel">
                <div class="proof-header">
                    <div>
                        <div class="proof-title">校对</div>
                        <div class="proof-subtitle">
                            {t(proofPreviewMessage)}
                        </div>
                    </div>
                    <button
                        class="icon-close proof-close"
                        title="关闭"
                        on:click={() => (showProofPanel = false)}>✕</button
                    >
                </div>

                <div class="proof-tabs">
                    <button
                        class:active={proofActiveTab === "check"}
                        on:click={() => {
                            proofActiveTab = "check";
                            runFullCheck();
                        }}>标题检查</button
                    >
                    <button
                        class:active={proofActiveTab === "toc"}
                        on:click={() => (proofActiveTab = "toc")}
                        >目录重排</button
                    >
                    <button
                        class:active={proofActiveTab === "builtin"}
                        on:click={() => (proofActiveTab = "builtin")}
                        >文本检查</button
                    >
                    <button
                        class:active={proofActiveTab === "ai"}
                        on:click={() => (proofActiveTab = "ai")}
                        >智能校对</button
                    >
                </div>

                <div class="proof-body">
                    {#if proofActiveTab === "toc"}
                        <div class="proof-section proof-toc-controls">
                            <div class="proof-row">
                                <label for="proof-title-scope">范围</label>
                                <CustomSelect
                                    id="proof-title-scope"
                                    value={proofTitleScope}
                                    options={[
                                        {
                                            value: "all",
                                            label: t("卷和章"),
                                        },
                                        {
                                            value: "chapters",
                                            label: t("只排章节"),
                                        },
                                        {
                                            value: "volumes",
                                            label: t("只排卷部"),
                                        },
                                        {
                                            value: "numbers-only",
                                            label: t("只转数字"),
                                        },
                                        {
                                            value: "regex",
                                            label: t("正则选取"),
                                        },
                                    ]}
                                    on:change={(event) =>
                                        (proofTitleScope =
                                            event.detail as ProofTitleScope)}
                                />
                            </div>
                            {#if proofTitleScope === "regex"}
                                <div class="proof-row vertical">
                                    <label for="proof-title-regex"
                                        >标题正则</label
                                    >
                                    <input
                                        id="proof-title-regex"
                                        bind:value={proofTitleRegex}
                                        placeholder="例如：^\\s*\\d+\\."
                                    />
                                </div>
                            {/if}
                            {#if proofTitleScope === "all" || proofTitleScope === "volumes" || proofTitleScope === "regex" || proofTitleScope === "numbers-only"}
                                <div class="proof-row">
                                    <label for="proof-volume-number-style"
                                        >卷数字</label
                                    >
                                    <CustomSelect
                                        id="proof-volume-number-style"
                                        value={proofVolumeNumberStyle}
                                        options={[
                                            {
                                                value: "chinese",
                                                label: t("一二三四"),
                                            },
                                            { value: "arabic", label: "1234" },
                                        ]}
                                        on:change={(event) =>
                                            (proofVolumeNumberStyle =
                                                event.detail as ProofNumberStyle)}
                                    />
                                </div>
                            {/if}
                            {#if proofTitleScope === "all" || proofTitleScope === "chapters" || proofTitleScope === "regex" || proofTitleScope === "numbers-only"}
                                <div class="proof-row">
                                    <label for="proof-chapter-number-style"
                                        >章数字</label
                                    >
                                    <CustomSelect
                                        id="proof-chapter-number-style"
                                        value={proofChapterNumberStyle}
                                        options={[
                                            {
                                                value: "chinese",
                                                label: t("一二三四"),
                                            },
                                            { value: "arabic", label: "1234" },
                                        ]}
                                        on:change={(event) =>
                                            (proofChapterNumberStyle =
                                                event.detail as ProofNumberStyle)}
                                    />
                                </div>
                            {/if}
                            <label class="proof-check">
                                <input
                                    type="checkbox"
                                    bind:checked={proofPerVolume}
                                />
                                每卷章节都从第一章开始
                            </label>
                            <button
                                class="proof-primary"
                                disabled={proofPreviewRows.length === 0}
                                on:click={applyProofTitleRewrite}
                            >
                                {proofTitleScope === "numbers-only"
                                    ? t("应用数字转换")
                                    : t("应用目录重排序")}
                            </button>
                        </div>

                        <div class="proof-preview">
                            <div class="proof-preview-head">
                                <span>原标题</span>
                                <span>修改后</span>
                            </div>
                            {#each visibleProofPreviewRows as row}
                                <div
                                    class:volume={row.kind === "volume"}
                                    class="proof-preview-row"
                                >
                                    <div
                                        class:sequence-broken={row.sequenceBroken}
                                        role="button"
                                        tabindex="0"
                                        title={row.sequenceBroken
                                            ? t(
                                                  "断序：当前应为第 {expected} 章，原标题为第 {original} 章",
                                                  {
                                                      expected:
                                                          row.expectedIndex,
                                                      original:
                                                          row.originalIndex,
                                                  },
                                              )
                                            : row.original}
                                        on:click={() =>
                                            jumpToProofTitleRow(row)}
                                        on:keydown={(e) => {
                                            if (
                                                e.key === "Enter" ||
                                                e.key === " "
                                            ) {
                                                jumpToProofTitleRow(row);
                                            }
                                        }}
                                    >
                                        {#if row.kind === "volume"}
                                            <button
                                                class="proof-volume-toggle"
                                                title={proofCollapsedVolumeKeys.has(
                                                    row.volumeKey,
                                                )
                                                    ? t("展开本卷")
                                                    : t("折叠本卷")}
                                                on:click|stopPropagation={() =>
                                                    toggleProofVolumeCollapse(
                                                        row.volumeKey,
                                                    )}
                                                >{proofCollapsedVolumeKeys.has(
                                                    row.volumeKey,
                                                )
                                                    ? "▶"
                                                    : "▼"}</button
                                            >
                                        {/if}
                                        <span>{row.original}</span>
                                    </div>
                                    <div
                                        class:cell-changed={row.changed}
                                        title={row.replacement}
                                    >
                                        {row.replacement}
                                    </div>
                                </div>
                            {:else}
                                <div class="proof-empty">暂无预览</div>
                            {/each}
                        </div>
                    {:else if proofActiveTab === "builtin"}
                        <div class="proof-section proof-regex-controls">
                            <div class="proof-row">
                                <label for="proof-text-tool">类型</label>
                                <CustomSelect
                                    id="proof-text-tool"
                                    value={proofTextTool}
                                    options={[
                                        {
                                            value: "builtin",
                                            label: t("内置规则"),
                                        },
                                        {
                                            value: "convert",
                                            label: t("繁简转换"),
                                        },
                                    ]}
                                    on:change={(event) => {
                                        proofTextTool =
                                            event.detail as typeof proofTextTool;
                                        proofRegexSelectedIds = new Set();
                                        proofConvertPreviewRows = [];
                                        proofConvertSelectedIds = new Set();
                                    }}
                                />
                            </div>
                            {#if proofTextTool === "builtin"}
                                <div class="proof-row">
                                    <label for="proof-builtin-rule">规则</label>
                                    <CustomSelect
                                        id="proof-builtin-rule"
                                        value={proofBuiltinRule}
                                        options={PROOF_BUILTIN_REGEX_RULES.map(
                                            (rule) => ({
                                                value: rule.id,
                                                label: t(rule.name),
                                            }),
                                        )}
                                        on:change={(event) =>
                                            (proofBuiltinRule =
                                                event.detail as ProofBuiltinRuleId)}
                                    />
                                </div>
                                <div class="proof-rule-note">
                                    {t(
                                        PROOF_BUILTIN_REGEX_RULES.find(
                                            (rule) =>
                                                rule.id === proofBuiltinRule,
                                        )?.description ?? "",
                                    )}
                                </div>
                                <div class="proof-actions-row">
                                    <button
                                        on:click={() =>
                                            setAllProofRegexRows(true)}
                                        >全选</button
                                    >
                                    <button
                                        on:click={() =>
                                            setAllProofRegexRows(false)}
                                        >全不选</button
                                    >
                                    <button
                                        class="proof-primary inline"
                                        disabled={proofRegexSelectedIds.size ===
                                            0}
                                        on:click={applySelectedBuiltinRegex}
                                        >替换选中</button
                                    >
                                    <button
                                        class="proof-primary inline"
                                        disabled={proofRegexPreviewRows.length ===
                                            0}
                                        on:click={applyAllBuiltinRegex}
                                        >全部替换</button
                                    >
                                </div>
                            {:else}
                                <div class="proof-row">
                                    <label for="proof-convert-direction"
                                        >方向</label
                                    >
                                    <CustomSelect
                                        id="proof-convert-direction"
                                        value={proofConvertDirection}
                                        options={[
                                            {
                                                value: "traditional-to-simplified",
                                                label: t("繁体转简体"),
                                            },
                                            {
                                                value: "simplified-to-traditional",
                                                label: t("简体转繁体"),
                                            },
                                        ]}
                                        on:change={(event) => {
                                            proofConvertDirection =
                                                event.detail as ProofConvertDirection;
                                            proofConvertPreviewRows = [];
                                            proofConvertSelectedIds = new Set();
                                        }}
                                    />
                                </div>
                                <div
                                    class="proof-actions-row proof-convert-actions"
                                >
                                    <button
                                        class="proof-primary inline"
                                        on:click={runProofConvertPreview}
                                    >
                                        查找
                                    </button>
                                    <button
                                        on:click={() =>
                                            setAllProofConvertRows(true)}
                                        >全选</button
                                    >
                                    <button
                                        on:click={() =>
                                            setAllProofConvertRows(false)}
                                        >全不选</button
                                    >
                                    <button
                                        class="proof-primary inline"
                                        disabled={proofConvertSelectedIds.size ===
                                            0}
                                        on:click={applySelectedConvertRows}
                                        >替换选中</button
                                    >
                                    <button
                                        class="proof-primary inline"
                                        disabled={proofConvertPreviewRows.length ===
                                            0}
                                        on:click={applyAllConvertRows}
                                        >全部替换</button
                                    >
                                    <button
                                        class="proof-primary inline"
                                        on:click={runProofFullConvert}
                                    >
                                        转换全文
                                    </button>
                                </div>
                            {/if}
                        </div>

                        {#if proofTextTool === "builtin"}
                            <div class="proof-regex-preview">
                                <div class="proof-regex-head">
                                    <span></span>
                                    <span>匹配内容</span>
                                    <span>替换后</span>
                                </div>
                                {#each proofRegexPreviewRows as row}
                                    <label class="proof-regex-row">
                                        <input
                                            type="checkbox"
                                            checked={proofRegexSelectedIds.has(
                                                row.id,
                                            )}
                                            on:change={(e) =>
                                                toggleProofRegexRow(
                                                    row.id,
                                                    (
                                                        e.currentTarget as HTMLInputElement
                                                    ).checked,
                                                )}
                                        />
                                        <span
                                            role="button"
                                            tabindex="0"
                                            title={row.original}
                                            on:click|preventDefault={() =>
                                                jumpToProofRegexRow(row)}
                                            on:keydown|preventDefault={(e) => {
                                                if (
                                                    e.key === "Enter" ||
                                                    e.key === " "
                                                ) {
                                                    jumpToProofRegexRow(row);
                                                }
                                            }}
                                        >
                                            {row.original}
                                        </span>
                                        <span
                                            title={row.replacement || t("删除")}
                                        >
                                            {row.replacement || t("删除")}
                                        </span>
                                    </label>
                                {:else}
                                    <div class="proof-empty">暂无匹配</div>
                                {/each}
                            </div>
                        {:else}
                            <div class="proof-regex-preview">
                                <div class="proof-regex-head">
                                    <span></span>
                                    <span>原文</span>
                                    <span>转换后</span>
                                </div>
                                {#each proofConvertPreviewRows as row}
                                    <label class="proof-regex-row">
                                        <input
                                            type="checkbox"
                                            checked={proofConvertSelectedIds.has(
                                                row.id,
                                            )}
                                            on:change={(e) =>
                                                toggleProofConvertRow(
                                                    row.id,
                                                    (
                                                        e.currentTarget as HTMLInputElement
                                                    ).checked,
                                                )}
                                        />
                                        <span
                                            role="button"
                                            tabindex="0"
                                            title={row.original}
                                            on:click|preventDefault={() =>
                                                jumpToProofConvertRow(row)}
                                            on:keydown|preventDefault={(e) => {
                                                if (
                                                    e.key === "Enter" ||
                                                    e.key === " "
                                                ) {
                                                    jumpToProofConvertRow(row);
                                                }
                                            }}
                                        >
                                            {row.original}
                                        </span>
                                        <span title={row.replacement}
                                            >{row.replacement}</span
                                        >
                                    </label>
                                {:else}
                                    <div class="proof-empty">
                                        点击查找后显示可转换内容
                                    </div>
                                {/each}
                            </div>
                        {/if}
                    {:else if proofActiveTab === "check"}
                        <div class="proof-check-panel">
                            <div
                                class="proof-section proof-word-check-controls"
                            >
                                <div class="proof-row">
                                    <label for="proof-word-min">低于字数</label>
                                    <input
                                        id="proof-word-min"
                                        type="number"
                                        min="0"
                                        bind:value={
                                            appSettings.wordCountMinThreshold
                                        }
                                        on:change={normalizeWordCheckSettings}
                                    />
                                </div>
                                <div class="proof-row">
                                    <label for="proof-word-max">高于字数</label>
                                    <input
                                        id="proof-word-max"
                                        type="number"
                                        min="0"
                                        bind:value={
                                            appSettings.wordCountMaxThreshold
                                        }
                                        on:change={normalizeWordCheckSettings}
                                    />
                                </div>
                            </div>
                            <div class="proof-actions-row check-actions">
                                <button
                                    class="proof-primary inline"
                                    on:click={runFullCheck}
                                >
                                    重新检查
                                </button>
                            </div>

                            <div class="proof-check-list">
                                <div class="check-sec">
                                    <div
                                        class="sec-title"
                                        role="button"
                                        tabindex="0"
                                        on:click={() =>
                                            (checkCollapseState.seq =
                                                !checkCollapseState.seq)}
                                        on:keydown={(e) =>
                                            e.key === "Enter" &&
                                            (checkCollapseState.seq =
                                                !checkCollapseState.seq)}
                                    >
                                        <span
                                            >{checkCollapseState.seq
                                                ? "▶"
                                                : "▼"} 断序检查 ({sequenceErrors.length})</span
                                        >
                                    </div>
                                    {#if !checkCollapseState.seq}
                                        <div class="tag-list">
                                            {#each sequenceErrors as e}
                                                <button
                                                    class="err-tag"
                                                    on:click={() =>
                                                        handleChapterClick(
                                                            e.id,
                                                            e.line,
                                                        )}
                                                >
                                                    <span class="err-tag-msg"
                                                        >{e.msg}</span
                                                    >
                                                    <span class="err-tag-title"
                                                        >{e.title}</span
                                                    >
                                                </button>
                                            {:else}<span class="toc-count"
                                                    >无</span
                                                >{/each}
                                        </div>
                                    {/if}
                                </div>

                                <div class="check-sec">
                                    <div
                                        class="sec-title"
                                        role="button"
                                        tabindex="0"
                                        on:click={() =>
                                            (checkCollapseState.title =
                                                !checkCollapseState.title)}
                                        on:keydown={(e) =>
                                            e.key === "Enter" &&
                                            (checkCollapseState.title =
                                                !checkCollapseState.title)}
                                    >
                                        <span
                                            >{checkCollapseState.title
                                                ? "▶"
                                                : "▼"} 标题内容 ({titleErrors.length})</span
                                        >
                                    </div>
                                    {#if !checkCollapseState.title}
                                        <div class="tag-list">
                                            {#each titleErrors as e}
                                                <button
                                                    class="err-tag"
                                                    on:click={() =>
                                                        handleChapterClick(
                                                            e.id,
                                                            e.line,
                                                        )}>{e.title}</button
                                                >
                                            {:else}<span class="toc-count"
                                                    >无</span
                                                >{/each}
                                        </div>
                                    {/if}
                                </div>

                                <div class="check-sec">
                                    <div
                                        class="sec-title"
                                        role="button"
                                        tabindex="0"
                                        on:click={() =>
                                            (checkCollapseState.word =
                                                !checkCollapseState.word)}
                                        on:keydown={(e) =>
                                            e.key === "Enter" &&
                                            (checkCollapseState.word =
                                                !checkCollapseState.word)}
                                    >
                                        <span
                                            >{checkCollapseState.word
                                                ? "▶"
                                                : "▼"} 字数检查 ({wordCountErrors.length})</span
                                        >
                                    </div>
                                    {#if !checkCollapseState.word}
                                        <div class="tag-list">
                                            {#each wordCountErrors as e}
                                                <button
                                                    class="err-tag"
                                                    on:click={() =>
                                                        handleChapterClick(
                                                            e.id,
                                                            e.line,
                                                        )}
                                                >
                                                    <span class="err-tag-title"
                                                        >{e.title}</span
                                                    >
                                                    <span class="err-tag-count"
                                                        >{e.val}</span
                                                    >
                                                </button>
                                            {:else}<span class="toc-count"
                                                    >无</span
                                                >{/each}
                                        </div>
                                    {/if}
                                </div>
                            </div>
                        </div>
                    {:else}
                        <div class="proof-section">
                            <div class="proof-row">
                                <label for="ai-proof-scope">范围</label>
                                <CustomSelect
                                    id="ai-proof-scope"
                                    value={aiProofingScope}
                                    disabled={aiProofingRunning}
                                    options={[
                                        {
                                            value: "current",
                                            label: t("当前章"),
                                        },
                                        ...(hasProofVolumeScope
                                            ? [
                                                  {
                                                      value: "volume",
                                                      label: t("当前卷"),
                                                  },
                                              ]
                                            : []),
                                        {
                                            value: "all",
                                            label: t("全书逐章"),
                                        },
                                    ]}
                                    on:change={(event) =>
                                        (aiProofingScope =
                                            event.detail as AiProofingScope)}
                                />
                            </div>
                            <div
                                class="proof-actions-row proof-convert-actions proof-ai-actions"
                            >
                                <button
                                    class="proof-primary proof-ai-action-btn"
                                    disabled={aiProofingRunning}
                                    on:click={runAiProofing}
                                    >{aiProofingRunning
                                        ? t("校对中...")
                                        : t("开始")}</button
                                >
                                <button
                                    class="proof-ai-action-btn"
                                    disabled={!aiProofingRunning}
                                    on:click={stopAiProofing}>停止</button
                                >
                                <button
                                    class="proof-ai-action-btn"
                                    class:active={aiProofingView ===
                                        "suggestions"}
                                    on:click={() =>
                                        (aiProofingView = "suggestions")}
                                    >建议</button
                                >
                                {#if aiProofingConfig.autoApprove}
                                    <button
                                        class="proof-ai-action-btn"
                                        class:active={aiProofingView ===
                                            "approval"}
                                        on:click={() =>
                                            (aiProofingView = "approval")}
                                        >审批</button
                                    >
                                {/if}
                                <button
                                    class="proof-ai-action-btn"
                                    class:active={aiProofingView === "log"}
                                    on:click={() => (aiProofingView = "log")}
                                    >日志</button
                                >
                            </div>
                        </div>

                        {#if aiProofingView === "suggestions"}
                            <div class="proof-regex-preview">
                                <div class="proof-regex-head">
                                    <span></span>
                                    <span>原文</span>
                                    <span>建议</span>
                                </div>
                                <div class="ai-proof-selection-bar">
                                    <span
                                        >已选 {aiProofingSelectedIds.size} / {aiProofingRows.length}</span
                                    >
                                    <button
                                        disabled={aiProofingRunning}
                                        on:click={() =>
                                            setAllAiProofingRows(true)}
                                        >全选</button
                                    >
                                    <button
                                        disabled={aiProofingRunning}
                                        on:click={() =>
                                            setAllAiProofingRows(false)}
                                        >全不选</button
                                    >
                                    <button
                                        class="proof-primary inline"
                                        disabled={aiProofingRunning ||
                                            aiProofingSelectedIds.size === 0}
                                        on:click={applySelectedAiProofingRows}
                                        >应用选中</button
                                    >
                                </div>
                                {#each aiProofingRows as row}
                                    <label class="proof-regex-row">
                                        <input
                                            type="checkbox"
                                            checked={aiProofingSelectedIds.has(
                                                row.id,
                                            )}
                                            on:change={(e) =>
                                                toggleAiProofingRow(
                                                    row.id,
                                                    (
                                                        e.currentTarget as HTMLInputElement
                                                    ).checked,
                                                )}
                                        />
                                        <span
                                            role="button"
                                            tabindex="0"
                                            title={t(
                                                "{chapter}\n原因：{reason}\n原文：{original}",
                                                {
                                                    chapter: row.chapterTitle,
                                                    reason: aiProofingReasonText(
                                                        row,
                                                    ),
                                                    original: row.original,
                                                },
                                            )}
                                            on:click|preventDefault={() =>
                                                jumpToAiProofingRow(row)}
                                            on:keydown|preventDefault={(e) => {
                                                if (
                                                    e.key === "Enter" ||
                                                    e.key === " "
                                                ) {
                                                    jumpToAiProofingRow(row);
                                                }
                                            }}
                                        >
                                            {compactAiProofingCellText(
                                                row.original,
                                            )}
                                        </span>
                                        <span
                                            class="ai-proof-replacement-cell"
                                            title={buildAiProofingReplacementTooltip(
                                                row,
                                            )}
                                            aria-label={buildAiProofingReplacementTooltip(
                                                row,
                                            )}
                                        >
                                            <span
                                                class="ai-proof-replacement-text"
                                            >
                                                {row.fullChapterRemoval
                                                    ? t("移除整章")
                                                    : compactAiProofingCellText(
                                                          row.replacement ||
                                                              t("删除"),
                                                      )}
                                            </span>
                                        </span>
                                    </label>
                                {:else}
                                    <div class="proof-empty">
                                        点击开始校对后显示建议
                                    </div>
                                {/each}
                            </div>
                        {:else if aiProofingView === "approval"}
                            <div class="proof-regex-preview">
                                <div class="proof-regex-head approval-head">
                                    <span>状态</span>
                                    <span>审批通过</span>
                                    <span>操作</span>
                                </div>
                                {#each aiApprovalAppliedBatches as batch}
                                    {#each batch.rows as row}
                                        <div
                                            class="proof-regex-row approval-row"
                                        >
                                            <span
                                                >{(
                                                    batch.revertedRowIds || []
                                                ).includes(row.id)
                                                    ? t("已撤销")
                                                    : t("已应用")}</span
                                            >
                                            <span
                                                role="button"
                                                tabindex="0"
                                                class="approval-result-cell approval-result-link"
                                                on:click|preventDefault={() =>
                                                    jumpToAiProofingRow(row)}
                                                on:keydown|preventDefault={(
                                                    e,
                                                ) => {
                                                    if (
                                                        e.key === "Enter" ||
                                                        e.key === " "
                                                    ) {
                                                        jumpToAiProofingRow(
                                                            row,
                                                        );
                                                    }
                                                }}
                                            >
                                                <small
                                                    >{row.original} -> {row.replacement ||
                                                        t(
                                                            "删除",
                                                        )}（{row.reason}）</small
                                                >
                                            </span>
                                            <span class="approval-action-cell">
                                                {#if (batch.revertedRowIds || []).includes(row.id)}
                                                    <button
                                                        type="button"
                                                        class="mini-action"
                                                        disabled={aiProofingRunning}
                                                        on:click={() =>
                                                            reapplyAiApprovalRow(
                                                                batch.id,
                                                                row.id,
                                                            )}
                                                        >{t("应用")}</button
                                                    >
                                                {:else}
                                                    <button
                                                        type="button"
                                                        class="mini-action"
                                                        disabled={aiProofingRunning}
                                                        on:click={() =>
                                                            revertAiApprovalRow(
                                                                batch.id,
                                                                row.id,
                                                            )}
                                                        >{t("撤销")}</button
                                                    >
                                                {/if}
                                            </span>
                                        </div>
                                    {/each}
                                {:else}
                                    <div class="proof-empty">
                                        暂无 AI 审批应用记录
                                    </div>
                                {/each}
                            </div>
                        {:else}
                            <div
                                role="log"
                                class="ai-proof-log ai-proof-log-view"
                                data-native-context-menu="true"
                                on:contextmenu|stopPropagation
                            >
                                {#each aiProofingLogs as item}
                                    <div>{t(item)}</div>
                                {:else}
                                    <div>暂无日志</div>
                                {/each}
                            </div>
                        {/if}
                    {/if}
                </div>

                <div class="proof-footer">
                    {t(proofMessage) ||
                        t("处理结果会显示在这里，文本修改后可用撤销返回。")}
                </div>
            </aside>
        {/if}
    </div>

    {#if showSettingsPanel}
        <div
            role="presentation"
            class="modal-overlay"
            on:click={() => {
                showSettingsPanel = false;
            }}
        >
            <div role="presentation" on:click|stopPropagation>
                <SettingsShell
                    title="偏好设置"
                    tabs={editorSettingsTabs}
                    activeTab={settingsActiveTab}
                    onTabChange={(tabId) => {
                        if (tabId === "fonts") openSettingsFontsTab();
                        else if (tabId === "styles") openSettingsStylesTab();
                        else if (tabId === "api") openSettingsApiTab();
                        else if (tabId === "ai") openSettingsAiTab();
                        else if (tabId === "proofLogs")
                            openSettingsProofLogsTab();
                        else if (tabId === "history") openSettingsHistoryTab();
                        else
                            settingsActiveTab =
                                tabId as typeof settingsActiveTab;
                    }}
                    onClose={() => (showSettingsPanel = false)}
                    actionLabel="保存并应用"
                    onAction={saveEditorSettings}
                    shellClass="editor-settings-modal"
                    contentClass="editor-settings-content"
                >
                    {#if settingsActiveTab === "display"}
                        <SettingsDisplayTab
                            bind:wordWrap={appSettings.wordWrap}
                            bind:showWhitespace={appSettings.showWhitespace}
                            bind:showLineBreaks={appSettings.showLineBreaks}
                            bind:clearHistoryOnSave={
                                appSettings.clearHistoryOnSave
                            }
                            bind:subsetFonts={appSettings.subsetFonts}
                            bind:wordCountMaxThreshold={
                                appSettings.wordCountMaxThreshold
                            }
                        />
                    {:else if settingsActiveTab === "fonts"}
                        <SettingsFontsTab
                            fonts={importedFonts}
                            message={fontSettingsMessage}
                            isImporting={isImportingFont}
                            renamingFileName={renamingFontFileName}
                            deletingFileName={deletingFontFileName}
                            onImport={importExternalFont}
                            onRename={renameImportedFont}
                            onDelete={deleteImportedFont}
                        />
                    {:else if settingsActiveTab === "styles"}
                        <SettingsStylesTab
                            message={styleSettingsMessage}
                            templates={styleTemplates}
                            selectedTemplateId={appSettings.selectedStyleTemplateId}
                            currentTemplateName={currentStyleTemplateName}
                            isImporting={isImportingStyleTemplate}
                            isSaving={isSavingStyleTemplate}
                            showSourceEditor={showStyleSourceEditor}
                            sourceDraft={styleSourceDraft}
                            blocks={styleBlocks}
                            bind:activeBlockId={activeStyleBlockId}
                            {fontFamilyOptions}
                            parseColor={parseCssColorValue}
                            onImport={importStyleTemplateFile}
                            onToggleSourceEditor={toggleStyleSourceEditor}
                            onReset={resetToolbarStyleBlocks}
                            onSave={saveCurrentStyleTemplate}
                            onSelectTemplate={selectStyleTemplate}
                            onRestoreBuiltin={restoreBuiltinStyleTemplateToDefault}
                            onSourceInput={handleStyleSourceInput}
                            onUpdateValue={updateToolbarStyleValue}
                            onUpdateColor={updateToolbarColorValue}
                        />
                    {:else if settingsActiveTab === "toc"}
                        <SettingsTocTab
                            rules={tocRegexRows}
                            presetPatterns={TOC_PRESET_PATTERNS}
                            bind:prefixLevel={tocPrefixLevel}
                            bind:prefixText={tocPrefixText}
                            onAddPrefix={addTocPrefixRule}
                            onUpdateRule={updateTocRegexRule}
                            onRemoveRule={removeTocRegexRule}
                            onResetRules={resetTocRegexRules}
                            onAddRule={addTocRegexRule}
                        />
                    {:else if settingsActiveTab === "api"}
                        <SettingsApiTab
                            message={aiSettingsMessage}
                            providers={aiProviders}
                            editorOpen={apiEditorOpen}
                            editorMode={apiEditorMode}
                            editorDraft={apiEditorDraft}
                            onAdd={addTxtAiProvider}
                            onEdit={editTxtAiProvider}
                            onRemove={removeTxtAiProvider}
                            onSave={saveTxtAiProviderEditor}
                            onCancel={cancelTxtAiProviderEditor}
                            onUpdateDraft={updateSelectedTxtAiProvider}
                        />
                    {:else if settingsActiveTab === "ai"}
                        <SettingsAiTab
                            message={aiSettingsMessage}
                            providers={aiProviders}
                            proofProviderId={txtAiProofingConfig.providerId}
                            approvalProviderId={txtAiProofingConfig.approvalProviderId}
                            bind:maxChapterChars={
                                aiProofingConfig.maxChapterChars
                            }
                            bind:responseTimeoutSec={
                                aiProofingConfig.responseTimeoutSec
                            }
                            bind:autoApprove={aiProofingConfig.autoApprove}
                            bind:extraPrompt={aiProofingConfig.extraPrompt}
                            onProofProviderChange={(providerId) => {
                                txtAiProofingConfig.providerId = providerId;
                                aiProofingConfig =
                                    proofingConfigForProvider(providerId);
                            }}
                            onApprovalProviderChange={(providerId) =>
                                (txtAiProofingConfig.approvalProviderId =
                                    providerId)}
                        />
                    {:else if settingsActiveTab === "proofLogs"}
                        <SettingsProofLogsTab
                            logs={proofLogList}
                            message={proofLogMessage}
                            selectedPath={selectedProofLogPath}
                            selectedContent={selectedProofLogContent}
                            onRefresh={() => loadProofLogs(false)}
                            onOpenLog={openProofLog}
                        />
                    {:else}
                        <SettingsHistoryTab
                            history={historyList}
                            onRestore={(h) => {
                                restoreTargetSnapshot = h;
                                showRestoreConfirm = true;
                            }}
                        />
                    {/if}
                </SettingsShell>
            </div>
        </div>
    {:else if showEpubModal || showHistoryPanel}
        <div
            role="presentation"
            class="modal-overlay"
            on:click={() => {
                showEpubModal = false;
                showHistoryPanel = false;
            }}
        >
            <div
                role="presentation"
                class="modal-content"
                class:epub-modal-shell={showEpubModal}
                on:click|stopPropagation
            >
                {#if showEpubModal}
                    <div class="p-header">
                        <span>制作 EPUB</span>
                        <button class="icon-close" on:click={closeAllPanels}
                            >✕</button
                        >
                    </div>
                    <div class="p-body epub-modal-body">
                        <div class="epub-main-layout">
                            <!-- 左侧：主要信息 -->
                            <div class="epub-fields-column">
                                <div class="set-row compact">
                                    <label for="et">书名:</label>
                                    <input
                                        id="et"
                                        type="text"
                                        value={displayEpubTitle()}
                                        on:input={(event) =>
                                            (epubMeta.title =
                                                event.currentTarget.value)}
                                        class="epub-input-small"
                                    />
                                </div>
                                <div class="set-row compact">
                                    <label for="ec">作者:</label>
                                    <input
                                        id="ec"
                                        type="text"
                                        value={displayEpubCreator()}
                                        on:input={(event) =>
                                            (epubMeta.creator =
                                                event.currentTarget.value)}
                                        class="epub-input-small"
                                    />
                                </div>
                                <div class="set-row compact align-start">
                                    <label for="ed">简介:</label>
                                    <textarea
                                        id="ed"
                                        rows="6"
                                        bind:value={epubMeta.description}
                                        class="epub-textarea"
                                        placeholder="请输入书籍简介..."
                                    ></textarea>
                                </div>
                                <div class="set-row compact align-start">
                                    <span class="set-label">标签:</span>
                                    <TagsEditor
                                        bind:tags={epubMeta.tags}
                                        suggestions={[]}
                                    />
                                </div>
                            </div>

                            <!-- 右侧：封面预览 -->
                            <div class="epub-cover-column">
                                <div
                                    class="epub-cover-preview"
                                    on:click={pickLocalCover}
                                    role="button"
                                    tabindex="0"
                                    on:keydown={(e) =>
                                        e.key === "Enter" &&
                                        (e.target as HTMLElement).click()}
                                >
                                    {#if coverPreviewUrl}
                                        <img
                                            src={coverPreviewUrl}
                                            alt="封面预检"
                                        />
                                        <div class="cover-hint">
                                            点击更换封面
                                        </div>
                                    {:else if epubMeta.cover_path}
                                        <div class="no-cover">
                                            <span>⏳</span>
                                            <span>加载中...</span>
                                        </div>
                                    {:else}
                                        <div class="no-cover">
                                            <span>➕</span>
                                            <span>添加封面</span>
                                        </div>
                                    {/if}
                                </div>
                                <div class="cover-source-actions">
                                    <button
                                        class="cover-source-btn primary"
                                        disabled={isCoverSearching ||
                                            isCoverApplying}
                                        on:click={searchCovers}
                                    >
                                        {isCoverSearching
                                            ? t("搜索中...")
                                            : t("搜索封面")}
                                    </button>
                                    <button
                                        class="cover-source-btn"
                                        disabled={isCoverApplying}
                                        on:click={pickLocalCover}
                                    >
                                        本地图片
                                    </button>
                                </div>
                                {#if coverSearchMessage}
                                    <div class="cover-search-status">
                                        {coverSearchMessage}
                                    </div>
                                {/if}
                            </div>
                        </div>

                        {#if coverSearchResults.length}
                            <div class="cover-results-panel">
                                <div class="cover-results-head">
                                    <span>封面结果</span>
                                    <small
                                        >点击图片使用，结果按书名和封面来源排序</small
                                    >
                                </div>
                                <div
                                    class="cover-result-grid"
                                    aria-label="封面搜索结果"
                                >
                                    {#each coverSearchResults as result (result.image_url)}
                                        <button
                                            class="cover-result-card"
                                            disabled={isCoverApplying}
                                            title={`${result.title}${result.source ? ` / ${result.source}` : ""}`}
                                            on:click={() =>
                                                applyRemoteCover(result)}
                                        >
                                            <span
                                                class="cover-result-image-wrap"
                                            >
                                                <img
                                                    src={result.image_url}
                                                    alt=""
                                                    loading="lazy"
                                                    aria-hidden="true"
                                                />
                                            </span>
                                            <span class="cover-result-info">
                                                <span class="cover-result-title"
                                                    >{result.title ||
                                                        t("未命名")}</span
                                                >
                                                <span
                                                    class="cover-result-source"
                                                    >{result.source ||
                                                        t("未知来源")}</span
                                                >
                                            </span>
                                        </button>
                                    {/each}
                                </div>
                            </div>
                        {/if}

                        {#if epubGenerationStatus !== "idle"}
                            <div
                                class="epub-status-line"
                                class:success={epubGenerationStatus ===
                                    "success"}
                            >
                                {epubGenerationStatus === "generating"
                                    ? t("正在制作 EPUB...")
                                    : t("EPUB 制作完成")}
                            </div>
                        {/if}

                        <div class="epub-modal-footer">
                            {#if epubGenerationStatus !== "success"}
                                <button
                                    class="epub-cancel"
                                    on:click={openAdvancedEpubMetadata}
                                >
                                    高级选项
                                </button>
                            {/if}
                            {#if epubGenerationStatus === "success"}
                                <button
                                    class="epub-cancel"
                                    on:click={openGeneratedEpubInEditor}
                                >
                                    用 EPUB 编辑器打开
                                </button>
                                <button
                                    class="epub-cancel"
                                    on:click={revealGeneratedEpub}
                                >
                                    打开文件位置
                                </button>
                            {/if}
                            <button
                                class="epub-confirm"
                                disabled={epubGenerationStatus === "generating"}
                                on:click={generateEpub}
                            >
                                {epubGenerationStatus === "generating"
                                    ? t("制作中...")
                                    : t("开始制作")}
                            </button>
                        </div>
                    </div>
                {:else if showHistoryPanel}
                    <div class="p-header">
                        <div style="display:flex; align-items:center;">
                            <button
                                class="icon-close"
                                style="font-size:18px; margin-right:8px; transform:rotate(180deg);"
                                on:click={() => {
                                    showHistoryPanel = false;
                                    showSettingsPanel = true;
                                }}>➜</button
                            >
                            <span>历史版本</span>
                        </div>
                        <button class="icon-close" on:click={closeAllPanels}
                            >✕</button
                        >
                    </div>
                    <div class="p-body scroll-p">
                        {#each historyList as h}
                            <button
                                class="hist-item"
                                on:click={() => {
                                    restoreTargetSnapshot = h;
                                    showRestoreConfirm = true;
                                }}
                            >
                                <span class="hist-time"
                                    >{formatDateTimeLocalized(
                                        h.timestamp * 1000,
                                    )}</span
                                >
                                <span class="hist-size"
                                    >{(h.size / 1024).toFixed(1)}KB</span
                                >
                            </button>
                        {:else}
                            <div class="empty-msg">暂无历史快照</div>
                        {/each}
                    </div>
                {/if}
            </div>
        </div>
    {/if}

    <!-- 历史回退确认弹窗 -->
    {#if showRestoreConfirm}
        <div
            role="presentation"
            class="modal-overlay"
            on:click={() => {
                showRestoreConfirm = false;
                restoreTargetSnapshot = null;
            }}
        >
            <div
                role="presentation"
                class="modal-content"
                style="max-width: 400px; padding: 30px; text-align: center;"
                on:click|stopPropagation
            >
                <div
                    style="font-size: 18px; margin-bottom: 20px; font-weight: bold;"
                >
                    确认回退到历史版本？
                </div>
                <div
                    style="color: var(--color-muted); margin-bottom: 30px; line-height:1.6;"
                >
                    当前版本将自动保存为新的历史记录。<br />
                    此操作可以再次回退。
                </div>
                <div style="display: flex; gap: 12px; justify-content: center;">
                    <button
                        class="btn-small"
                        style="flex: 1; max-width: 120px;"
                        on:click={() => {
                            showRestoreConfirm = false;
                            restoreTargetSnapshot = null;
                        }}
                    >
                        取消
                    </button>
                    <button
                        class="btn-small epub-confirm"
                        style="flex: 1; max-width: 120px; background: var(--color-accent); color: var(--color-accent-contrast); border: none;"
                        on:click={confirmRestore}
                    >
                        确认回退
                    </button>
                </div>
            </div>
        </div>
    {/if}

    {#if false && showCheckPanel}
        <div
            class="check-panel"
            style="left: {checkPanelPos.x}px; top: {checkPanelPos.y}px;"
        >
            <!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_element_interactions -->
            <div
                class="find-header"
                on:mousedown={(e) => startDrag(e, "check")}
                role="application"
                aria-label="拖拽以移动内容检查面板"
            >
                <span class="find-title">全书检查</span>
                <button
                    class="icon-close"
                    on:click={() => (showCheckPanel = false)}>✕</button
                >
            </div>
            <div
                class="find-body scroll-p"
                style="max-height: 400px; overflow-y: auto;"
            >
                <!-- 章节跳转连贯性 -->
                <div class="check-sec">
                    <div
                        class="sec-title"
                        role="button"
                        tabindex="0"
                        on:click={() =>
                            (checkCollapseState.seq = !checkCollapseState.seq)}
                        on:keydown={(e) =>
                            e.key === "Enter" &&
                            (checkCollapseState.seq = !checkCollapseState.seq)}
                    >
                        <span
                            >{checkCollapseState.seq ? "▶" : "▼"} 断序检查 ({sequenceErrors.length})</span
                        >
                    </div>
                    {#if !checkCollapseState.seq}
                        <div class="tag-list">
                            {#each sequenceErrors as e}
                                <button
                                    class="err-tag"
                                    on:click={() =>
                                        handleChapterClick(e.id, e.line)}
                                >
                                    <span class="err-tag-msg">{e.msg}</span>
                                    <span class="err-tag-title">{e.title}</span>
                                </button>
                            {:else}<span class="toc-count">无</span>{/each}
                        </div>
                    {/if}
                </div>

                <!-- 标题空 -->
                <div class="check-sec">
                    <div
                        class="sec-title"
                        role="button"
                        tabindex="0"
                        on:click={() =>
                            (checkCollapseState.title =
                                !checkCollapseState.title)}
                        on:keydown={(e) =>
                            e.key === "Enter" &&
                            (checkCollapseState.title =
                                !checkCollapseState.title)}
                    >
                        <span
                            >{checkCollapseState.title ? "▶" : "▼"} 标题内容 ({titleErrors.length})</span
                        >
                    </div>
                    {#if !checkCollapseState.title}
                        <div class="tag-list">
                            {#each titleErrors as e}
                                <button
                                    class="err-tag"
                                    on:click={() =>
                                        handleChapterClick(e.id, e.line)}
                                    >{e.title}</button
                                >
                            {:else}<span class="toc-count">无</span>{/each}
                        </div>
                    {/if}
                </div>

                <!-- 字数 -->
                <div class="check-sec">
                    <div
                        class="sec-title"
                        role="button"
                        tabindex="0"
                        on:click={() =>
                            (checkCollapseState.word =
                                !checkCollapseState.word)}
                        on:keydown={(e) =>
                            e.key === "Enter" &&
                            (checkCollapseState.word =
                                !checkCollapseState.word)}
                    >
                        <span
                            >{checkCollapseState.word ? "▶" : "▼"} 字数检查 ({wordCountErrors.length})</span
                        >
                    </div>
                    {#if !checkCollapseState.word}
                        <div class="tag-list">
                            {#each wordCountErrors as e}
                                <button
                                    class="err-tag"
                                    on:click={() =>
                                        handleChapterClick(e.id, e.line)}
                                    >{e.title} ({e.val})</button
                                >
                            {:else}<span class="toc-count">无</span>{/each}
                        </div>
                    {/if}
                </div>
            </div>
        </div>
    {/if}
</main>

<!-- Context Menu -->
<ContextMenu enableTitleActions={true} />

{#if showCloseDialog}
    <div class="dialog-overlay">
        <div class="dialog">
            <div class="dialog-header">未保存的更改</div>
            <div class="dialog-content">
                当前文件包含未保存的更改，是否保存并退出？
            </div>
            <div class="dialog-actions">
                <!-- 假设 saveFile 已存在 -->
                <button
                    class="btn primary"
                    on:click={handleDialogSave}
                    disabled={isDialogSaving}
                >
                    {isDialogSaving ? t("保存中...") : t("保存")}
                </button>
                <button
                    class="btn danger"
                    on:click={handleDialogDiscard}
                    disabled={isDialogSaving}>不保存</button
                >
                <button
                    class="btn secondary"
                    on:click={handleDialogCancel}
                    disabled={isDialogSaving}>取消</button
                >
            </div>
        </div>
    </div>
{/if}

<style>
    /* Dialog Styles (Matched with Epub Editor) */
    .dialog-overlay {
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background: var(--color-overlay);
        display: flex;
        justify-content: center;
        align-items: center;
        z-index: 2000; /* High z-index */
    }

    .dialog {
        background: var(--color-surface);
        padding: 20px;
        border-radius: var(--radius-sm);
        box-shadow: var(--shadow-md);
        min-width: 300px;
        color: var(--color-text);
    }

    .dialog-header {
        font-size: 18px;
        font-weight: bold;
        margin-bottom: 15px;
    }

    .dialog-content {
        margin-bottom: 20px;
        color: var(--color-text);
    }

    .dialog-actions {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
    }

    .btn {
        padding: 8px 16px;
        border-radius: var(--radius-xs);
        border: none;
        cursor: pointer;
        font-weight: 500;
        font-size: 14px;
    }
    .btn.primary {
        background: var(--color-accent);
        color: var(--color-accent-contrast);
    }

    .btn.danger {
        background: var(--color-danger);
        color: var(--color-accent-contrast);
    }

    .btn.secondary {
        background: var(--color-border);
        color: var(--color-text);
    }
    :global(body) {
        margin: 0;
        background: var(--color-surface);
        overflow: hidden;
        -webkit-touch-callout: none;
        -webkit-user-select: none;
        -moz-user-select: none;
        user-select: none;

        font-family: system-ui;
    }
    .app-container {
        display: flex;
        flex-direction: column;
        height: 100vh;
        width: 100vw;
    }
    button {
        height: var(--control-height);
        min-width: 40px;
        border-radius: var(--radius-xs);
        border: 1px solid var(--color-border-strong);
        background: var(--color-surface);
        font-size: 18px;
        display: flex;
        align-items: center;
        justify-content: center;
        outline: none;
        transition: 0.1s;
    }
    button:active {
        background: var(--color-border);
        transform: translateY(0.5px) scale(0.98);
    }

    .main-body {
        flex: 1;
        display: flex;
        overflow: hidden;
        position: relative;
    }

    .proof-panel {
        width: 400px;
        min-width: 360px;
        max-width: min(440px, 44vw);
        background: var(--color-surface);
        border-left: 1px solid var(--color-border);
        display: flex;
        flex-direction: column;
        flex-shrink: 0;
        overflow: hidden;
    }

    .mini-action {
        height: var(--control-height);
        min-width: 0;
        padding: 0 12px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
        color: var(--color-text-soft);
        font-size: 12px;
        font-weight: 700;
        box-shadow: var(--shadow-xs);
    }

    .proof-header {
        height: 54px;
        min-height: 54px;
        padding: 6px 12px;
        border-bottom: 1px solid var(--color-border);
        background: var(--color-surface-soft);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        box-sizing: border-box;
    }

    .proof-header > div:first-child {
        min-width: 0;
    }

    .proof-title {
        color: var(--color-text);
        font-size: 16px;
        font-weight: 800;
        line-height: 1.4;
    }

    .proof-subtitle {
        color: var(--color-muted);
        font-size: 12px;
        line-height: 1.5;
        margin-top: 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .proof-close {
        flex-shrink: 0;
    }

    .proof-tabs {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 6px;
        padding: 8px 10px;
        border-bottom: 1px solid var(--color-border);
        background: var(--color-surface-soft);
    }

    .proof-tabs button {
        height: 30px;
        min-width: 0;
        font-size: 12px;
        border-radius: var(--radius-xs);
    }

    .proof-tabs button.active {
        background: var(--color-accent-soft);
        border-color: var(--color-accent);
        color: var(--color-accent-deep);
    }

    .proof-body {
        flex: 1;
        min-height: 0;
        overflow: hidden;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        background: var(--color-surface);
    }

    .proof-section {
        display: flex;
        flex-direction: column;
        gap: 10px;
        flex-shrink: 0;
    }

    .proof-toc-controls {
        max-height: 232px;
    }

    .proof-word-check-controls {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
    }

    .proof-word-check-controls .proof-row {
        min-width: 0;
    }

    .proof-word-check-controls .proof-row label {
        width: auto;
        min-width: 74px;
        white-space: nowrap;
    }

    .proof-word-check-controls .proof-row input {
        min-width: 0;
        width: 100%;
        box-sizing: border-box;
    }

    .proof-row {
        display: flex;
        align-items: center;
        gap: 10px;
    }

    .proof-row.vertical {
        align-items: stretch;
        flex-direction: column;
        gap: 6px;
    }

    .proof-row label,
    .proof-check {
        color: var(--color-text-soft);
        font-size: 13px;
        font-weight: 700;
    }

    .proof-row label {
        width: 72px;
        flex-shrink: 0;
    }

    .proof-row.vertical label {
        width: auto;
    }

    .proof-row input {
        min-width: 0;
        flex: 1;
        box-sizing: border-box;
        border: 1px solid var(--color-border-strong);
        border-radius: var(--radius-xs);
        color: var(--color-text);
        font-size: 13px;
        outline: none;
    }

    .proof-row input {
        padding: 7px 9px;
        background: var(--color-surface);
    }

    .proof-row input:focus {
        border-color: var(--color-accent);
        box-shadow: var(--focus-ring);
    }

    .proof-check {
        display: flex;
        align-items: center;
        gap: 8px;
        font-weight: 500;
        cursor: pointer;
        line-height: 1.5;
    }

    .proof-check input {
        width: 16px;
        height: 16px;
        margin: 0;
        accent-color: var(--color-accent);
    }

    .proof-primary {
        width: 100%;
        height: 36px;
        background: var(--color-accent);
        border-color: var(--color-accent);
        color: var(--color-accent-contrast);
        font-size: 13px;
        font-weight: 700;
    }

    .proof-primary:disabled {
        opacity: 0.46;
        cursor: not-allowed;
    }

    .proof-primary.inline {
        width: auto;
        min-width: 96px;
        padding: 0 12px;
    }

    .proof-preview {
        flex: 1;
        min-height: 0;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        overflow: auto;
        background: var(--color-surface);
    }

    .proof-preview-head,
    .proof-preview-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 0;
    }

    .proof-preview-head {
        position: sticky;
        top: 0;
        z-index: 3;
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
        font-size: 12px;
        font-weight: 800;
    }

    .proof-preview-head span,
    .proof-preview-row div {
        min-width: 0;
        padding: 8px 10px;
        border-right: 1px solid var(--color-border);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .proof-preview-head span:last-child,
    .proof-preview-row div:last-child {
        border-right: 0;
    }

    .proof-preview-row {
        border-top: 1px solid var(--color-hover);
        color: var(--color-text-soft);
        font-size: 12px;
    }

    .proof-preview-row.volume {
        position: sticky;
        top: 31px;
        z-index: 2;
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
        font-weight: 800;
        box-shadow: 0 1px 0 var(--color-border);
    }

    .proof-preview-row.volume .cell-changed {
        background: var(--color-accent-quiet);
    }

    .proof-preview-row .sequence-broken {
        background: var(--color-surface-raised);
        color: var(--color-danger);
    }

    .proof-preview-row .cell-changed {
        background: var(--color-accent-quiet);
        color: var(--color-accent-deep);
    }

    .proof-preview-row > div:first-child {
        display: flex;
        align-items: center;
        cursor: pointer;
    }

    .proof-preview-row > div:first-child > span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .proof-volume-toggle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        min-width: 20px;
        margin: 0 6px 0 0;
        padding: 0;
        border: 0;
        background: transparent;
        color: inherit;
        box-shadow: none;
        font-size: 11px;
        vertical-align: middle;
    }

    .proof-check-panel {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: 10px;
        overflow: hidden;
    }

    .proof-check-list {
        flex: 1;
        min-height: 0;
        overflow: auto;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }

    .check-actions {
        grid-template-columns: 1fr;
    }

    .proof-empty {
        padding: 18px;
        text-align: center;
        color: var(--color-muted);
        font-size: 13px;
    }

    .proof-rule-note {
        color: var(--color-muted);
        font-size: 12px;
        line-height: 1.5;
        padding: 8px 10px;
        border-radius: var(--radius-xs);
        background: var(--color-surface-soft);
        border: 1px solid var(--color-border);
    }

    .ai-proof-log {
        flex: 1;
        min-height: 0;
        max-height: none;
        overflow: auto;
        padding: 8px 10px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
        font-family: Consolas, "Microsoft YaHei", monospace;
        font-size: 11px;
        line-height: 1.5;
        white-space: pre-wrap;
        cursor: text;
        -webkit-user-select: text;
        -moz-user-select: text;
        user-select: text;
    }

    .proof-actions-row {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 8px;
        align-items: center;
    }

    .proof-actions-row button {
        min-width: 0;
        height: var(--control-height);
        font-size: 12px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .proof-convert-actions {
        grid-template-columns: repeat(auto-fit, minmax(64px, 1fr));
    }

    .proof-convert-actions button {
        width: 100%;
    }

    .proof-convert-actions button.active {
        border-color: var(--color-accent);
        background: var(--color-accent-quiet);
        color: var(--color-accent-deep);
        font-weight: 800;
    }

    .ai-proof-selection-bar {
        position: sticky;
        top: 29px;
        z-index: 1;
        display: grid;
        grid-template-columns: minmax(0, 1fr) 58px 68px 86px;
        gap: 8px;
        align-items: center;
        padding: 8px 10px;
        border-top: 1px solid var(--color-border);
        border-bottom: 1px solid var(--color-border);
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
        font-size: 12px;
    }

    .ai-proof-selection-bar button {
        min-width: 0;
        height: 30px;
        padding: 0 8px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        background: var(--color-surface);
        color: var(--color-text-soft);
        font-size: 12px;
        white-space: nowrap;
    }

    .proof-regex-preview {
        flex: 1;
        min-height: 0;
        overflow: auto;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
    }

    .proof-regex-head,
    .proof-regex-row {
        display: grid;
        grid-template-columns: 34px minmax(0, 1.15fr) minmax(0, 0.85fr);
        align-items: stretch;
    }

    .proof-regex-head {
        position: sticky;
        top: 0;
        z-index: 1;
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
        font-size: 12px;
        font-weight: 800;
    }

    .proof-regex-head span,
    .proof-regex-row > span {
        min-width: 0;
        padding: 8px 10px;
        border-right: 1px solid var(--color-border);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .proof-regex-row {
        border-top: 1px solid var(--color-hover);
        color: var(--color-text-soft);
        font-size: 12px;
        cursor: pointer;
    }

    .proof-regex-row input {
        width: 16px;
        height: 16px;
        margin: auto;
        accent-color: var(--color-accent);
    }

    .ai-proof-replacement-cell {
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .ai-proof-replacement-text {
        display: block;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .approval-head,
    .approval-row {
        grid-template-columns: 74px minmax(0, 1fr) 82px;
    }

    .proof-ai-actions {
        grid-template-columns: repeat(5, minmax(0, 1fr));
    }

    .proof-ai-actions button {
        width: 100%;
        min-width: 0;
    }

    .proof-ai-action-btn {
        width: 100%;
        min-width: 0 !important;
        height: 36px !important;
        padding: 0 10px !important;
        justify-content: center;
    }

    .approval-result-cell {
        display: flex;
        flex-direction: column;
        gap: 4px;
        align-items: flex-start;
        white-space: normal !important;
        overflow: visible !important;
        text-overflow: clip !important;
        line-height: 1.45;
    }

    .approval-result-link {
        cursor: pointer;
        transition: background 0.12s ease;
    }

    .approval-result-link:hover {
        background: var(--color-hover);
    }

    .approval-result-link:focus {
        outline: none;
        background: var(--color-accent-quiet);
        box-shadow: inset 0 0 0 1px
            color-mix(in srgb, var(--color-accent) 40%, transparent);
    }

    .approval-result-cell small {
        display: block;
        width: 100%;
        color: var(--color-muted);
        font-size: 12px;
        line-height: 1.45;
        white-space: normal;
        word-break: break-word;
    }

    .approval-action-cell {
        display: flex;
        align-items: center;
    }

    .approval-row .mini-action {
        width: 100%;
        height: 26px;
        font-size: 12px;
    }

    .proof-footer {
        min-height: 38px;
        padding: 9px 12px;
        border-top: 1px solid var(--color-border);
        background: var(--color-surface-soft);
        color: var(--color-accent);
        font-size: 12px;
        line-height: 1.5;
        box-sizing: border-box;
    }

    .toc-count {
        color: var(--color-muted);
        font-size: 11px;
        margin-left: auto; /* Push to right */
    }

    .editor-wrapper {
        flex: 1;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        position: relative;
        display: flex;
    }
    .loading {
        position: absolute;
        inset: 0;
        background: var(--color-surface-raised);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 50;
    }

    .epub-textarea {
        flex: 1;
        min-width: 0;
        width: 100%;
        box-sizing: border-box;
        padding: 8px;
        background: var(--color-surface);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        resize: vertical;
        font-family: inherit;
        font-size: 13px;
        line-height: 1.6;
        /* text-indent: 2em; 移除强制缩进，使用原文缩进 */
    }

    .p-header {
        width: 100%;
        box-sizing: border-box;
        padding: 10px 15px;
        background: var(--color-surface-soft);
        border-bottom: 1px solid var(--color-border);
        display: flex;
        justify-content: space-between;
        align-items: center;
        user-select: none;
    }
    .p-body {
        padding: 15px;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .modal-overlay {
        position: fixed;
        inset: 0;
        background: var(--color-overlay);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 2000;
        padding: 20px;
        box-shadow: var(--shadow-pop);
    }
    .modal-content {
        background: var(--color-surface);
        width: 100%;
        max-width: 520px;
        border-radius: var(--radius-lg);
        overflow: hidden;
        display: flex;
        flex-direction: column;
        box-shadow: var(--shadow-pop);
    }

    .epub-modal-shell {
        width: min(900px, calc(100vw - 48px));
        max-width: min(900px, calc(100vw - 48px));
        max-height: calc(100vh - 48px);
    }

    .epub-modal-shell .p-body {
        min-width: 0;
        min-height: 0;
        overflow: auto;
    }

    .hist-item {
        width: 100%;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        column-gap: 24px;
        text-align: left;
    }

    .hist-time {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .hist-size {
        min-width: 72px;
        justify-self: end;
        text-align: right;
        color: var(--color-muted);
        font-family: monospace;
        font-size: 12px;
    }

    /* EPUB 制作面板重构样式 */
    .epub-modal-body {
        width: 100%;
        max-width: none !important;
        box-sizing: border-box;
        font-size: 13px;
        color: var(--color-text-soft);
        display: flex;
        flex-direction: column;
        min-height: 0;
        max-height: calc(100vh - 150px);
    }

    .epub-main-layout {
        display: flex;
        gap: 24px;
        margin-bottom: 12px;
        min-width: 0;
        flex: 0 0 auto;
    }

    .epub-fields-column {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 12px;
    }

    .epub-cover-column {
        width: 162px;
        flex-shrink: 0;
        display: flex;
        flex-direction: column;
        min-height: 0;
    }

    .set-row.compact {
        margin-bottom: 0;
        gap: 12px;
        align-items: center;
        min-width: 0;
    }
    .set-row.align-start {
        align-items: flex-start !important;
    }
    .set-row.align-start label {
        margin-top: 10px !important;
    }

    .set-row.compact label {
        width: 50px;
        font-weight: 500;
        color: var(--color-muted);
        font-size: 13px;
        margin: 0;
    }

    .epub-input-small {
        height: 32px !important;
        font-size: 13px !important;
        padding: 0 10px !important;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        flex: 1;
        min-width: 0;
        width: auto;
    }

    .epub-cover-preview {
        width: 100%;
        aspect-ratio: 3 / 4;
        height: auto;
        border: 2px dashed var(--color-border);
        border-radius: var(--radius-sm);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        overflow: hidden;
        position: relative;
        background: var(--color-surface-soft);
        transition: all 0.2s;
    }

    .epub-cover-preview:hover {
        border-color: var(--color-accent);
        background: var(--color-accent-quiet);
    }

    .epub-cover-preview img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        object-position: center;
    }

    .epub-cover-preview .no-cover {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        color: var(--color-muted);
    }

    .epub-cover-preview .no-cover span:first-child {
        font-size: 24px;
    }

    .cover-hint {
        position: absolute;
        left: 8px;
        right: 8px;
        bottom: 8px;
        width: auto;
        border-radius: 999px;
        /* 提示条压在封面图上：底永远是深遮罩，字就固定用白；
           不能用 --color-surface，深色主题下它是深灰，会和遮罩糊成一片 */
        background: var(--color-overlay-strong);
        color: #fff;
        font-size: 11px;
        padding: 4px 8px;
        text-align: center;
        opacity: 0;
        transition: opacity 0.2s;
    }

    .epub-cover-preview:hover .cover-hint {
        opacity: 1;
    }

    .cover-source-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        margin-top: 10px;
    }

    .cover-source-btn {
        height: 32px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
        color: var(--color-text-soft);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: var(--shadow-xs);
        transition: all 0.18s ease;
    }

    .cover-source-btn.primary {
        border-color: var(--color-accent);
        background: var(--color-accent);
        color: var(--color-accent-contrast);
    }

    .cover-source-btn:hover:not(:disabled) {
        transform: translateY(-1px);
        box-shadow: none;
    }

    .cover-source-btn:disabled {
        cursor: not-allowed;
        opacity: 0.6;
    }

    .cover-search-status {
        margin-top: 8px;
        color: var(--color-muted);
        font-size: 12px;
        line-height: 1.4;
        max-height: 34px;
        overflow: hidden;
        word-break: break-word;
    }

    .cover-results-panel {
        margin: 0 0 12px;
        padding: 12px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface-raised);
        box-shadow: var(--shadow-xs);
        display: flex;
        flex: 0 1 auto;
        flex-direction: column;
        min-height: 0;
        max-height: clamp(300px, 40vh, 420px);
        overflow: hidden;
    }

    .cover-results-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 10px;
    }

    .cover-results-head span {
        color: var(--color-text);
        font-size: 14px;
        font-weight: 700;
    }

    .cover-results-head small {
        min-width: 0;
        color: var(--color-muted);
        font-size: 12px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .cover-result-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(96px, 116px));
        justify-content: start;
        gap: 12px;
        align-content: start;
        grid-auto-rows: max-content;
        max-height: none;
        padding: 2px 2px 4px;
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
    }

    .cover-result-card {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        justify-content: flex-start;
        min-width: 0;
        width: 100%;
        height: auto;
        min-height: 0 !important;
        padding: 0;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
        overflow: hidden;
        cursor: pointer;
        box-shadow: var(--shadow-xs);
        text-align: left;
        transition: all 0.18s ease;
    }

    .cover-result-card:hover:not(:disabled) {
        border-color: var(--color-accent);
        transform: translateY(-1px);
        box-shadow: none;
    }

    .cover-result-image-wrap {
        position: relative;
        display: block;
        width: 100%;
        aspect-ratio: 3 / 4;
        height: auto;
        min-height: 0;
        flex: 0 0 auto;
        background: var(--color-surface-soft);
    }

    .cover-result-card img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: contain;
    }

    .cover-result-info {
        display: grid;
        gap: 2px;
        padding: 7px 8px 8px;
        min-width: 0;
        width: 100%;
        box-sizing: border-box;
    }

    .cover-result-title {
        display: block;
        min-width: 0;
        color: var(--color-text-soft);
        font-size: 12px;
        font-weight: 650;
        line-height: 1.25;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .cover-result-source {
        min-width: 0;
        color: var(--color-muted);
        font-size: 11px;
        line-height: 1.2;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .epub-status-line {
        margin: -2px 0 12px;
        padding: 10px 12px;
        border: 1px solid
            color-mix(in srgb, var(--color-accent) 24%, transparent);
        border-radius: var(--radius-sm);
        background: var(--color-accent-quiet);
        color: var(--color-accent-deep);
        font-size: 13px;
        font-weight: 700;
    }

    .epub-status-line.success {
        border-color: color-mix(in srgb, var(--color-success) 30%, transparent);
        background: var(--color-success-soft);
        color: var(--color-success);
    }

    .epub-modal-footer {
        display: flex;
        gap: 12px;
        margin-top: auto;
        padding-top: 10px;
        min-width: 0;
        flex: 0 0 auto;
        background: transparent;
    }

    .epub-modal-footer button {
        flex: 1;
        height: 40px;
        font-size: 14px;
    }

    /* 检查面板样式 */
    .check-sec {
        padding: 8px 12px;
        border-bottom: 1px solid var(--color-border);
    }
    .check-sec:last-child {
        border-bottom: none;
    }
    .sec-title {
        font-size: 13px;
        font-weight: bold;
        color: var(--color-text-soft);
        cursor: pointer;
        padding: 4px 0;
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .tag-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 0;
    }
    .err-tag {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        background: var(--color-danger-soft);
        border: 1px solid
            color-mix(
                in srgb,
                var(--color-danger-soft) 92%,
                var(--color-danger)
            );
        border-radius: var(--radius-xs);
        padding: 6px 10px;
        font-size: 12px;
        color: var(--color-danger);
        cursor: pointer;
        text-align: left;
        line-height: 1.4;
        transition: 0.2s;
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 8px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        justify-content: flex-start;
    }
    .err-tag:hover {
        background: var(--color-danger-soft);
        border-color: color-mix(in srgb, var(--color-danger) 38%, transparent);
    }
    .err-tag-title {
        font-weight: bold;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .err-tag-msg {
        flex-shrink: 0;
        font-size: 11px;
        color: var(--color-danger);
        font-weight: bold;
        font-family: monospace;
    }

    .err-tag-count {
        flex-shrink: 0;
        margin-left: auto;
        color: var(--color-muted);
        font-size: 11px;
        font-weight: 700;
        font-family: monospace;
    }

    .find-header {
        padding: 10px 14px;
        background: var(--color-surface-soft);
        border-bottom: 1px solid var(--color-border);
        display: flex;
        justify-content: space-between;
        align-items: center;
        cursor: move;
    }
    .find-title {
        font-size: 14px;
        font-weight: bold;
        color: var(--color-text);
    }
    .icon-close {
        background: none;
        border: none;
        font-size: 16px;
        color: var(--color-muted);
        cursor: pointer;
        padding: 4px;
        min-width: 0;
    }
    .icon-close:hover {
        color: var(--color-danger);
    }
    .scroll-p::-webkit-scrollbar {
        width: 6px;
    }
    .scroll-p::-webkit-scrollbar-thumb {
        background: var(--color-border);
        border-radius: var(--radius-xs);
    }

    /* Modern UI overrides */
    :global(body) {
        background: var(--color-canvas);
        color: var(--color-text);
        font-family: var(--font-ui);
    }

    .app-container {
        background: var(--color-canvas);
    }

    button {
        height: var(--control-height);
        min-width: 38px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
        color: var(--color-text-soft);
        box-shadow: var(--shadow-xs);
        cursor: pointer;
        transition:
            transform var(--transition-fast),
            border-color var(--transition-fast),
            background var(--transition-fast),
            box-shadow var(--transition-fast),
            color var(--transition-fast);
    }

    button:hover:not(:disabled) {
        border-color: var(--color-border-strong);
        background: var(--color-hover);
        color: var(--color-text);
        box-shadow: var(--shadow-sm);
    }

    button:active:not(:disabled) {
        background: var(--color-active);
        transform: translateY(1px) scale(0.98);
        box-shadow: var(--shadow-xs);
    }

    button:disabled {
        opacity: 0.52;
        box-shadow: none;
    }

    .btn.primary,
    .epub-confirm {
        background: var(--color-accent);
        border-color: var(--color-accent);
        color: var(--color-accent-contrast);
        box-shadow: none;
    }

    /* 作用域内的 button:hover 特异性更高，需单独保住主色填充 */
    .btn.primary:hover:not(:disabled),
    .epub-confirm:hover:not(:disabled),
    .proof-primary:hover:not(:disabled),
    .cover-source-btn.primary:hover:not(:disabled) {
        background: var(--color-accent-hover);
        border-color: var(--color-accent-hover);
        color: var(--color-accent-contrast);
    }

    .btn.secondary,
    .epub-cancel,
    .btn-small {
        background: var(--color-surface);
        color: var(--color-text-soft);
    }

    .btn.danger {
        background: var(--color-danger);
        border-color: var(--color-danger);
        color: var(--color-accent-contrast);
    }

    .btn.danger:hover:not(:disabled) {
        background: var(--color-danger);
        border-color: var(--color-danger);
        color: var(--color-accent-contrast);
    }

    .main-body {
        background: var(--color-canvas);
    }

    .proof-panel {
        background: var(--color-surface);
        border-right: 1px solid var(--color-border);
    }

    .proof-header,
    .proof-tabs,
    .proof-footer {
        background: var(--color-surface-soft);
        border-color: var(--color-border);
    }

    .proof-title {
        color: var(--color-text);
    }

    .proof-subtitle,
    .proof-row label,
    .proof-check,
    .proof-rule-note {
        color: var(--color-text-soft);
    }

    .proof-body {
        background: var(--color-surface-soft);
    }

    .proof-tabs button {
        border-radius: var(--radius-xs);
    }

    .proof-tabs button.active {
        background: var(--color-accent-soft);
        border-color: var(--color-accent);
        color: var(--color-accent-deep);
        box-shadow: none;
    }

    .proof-primary {
        background: var(--color-accent);
        border-color: var(--color-accent);
        color: var(--color-accent-contrast);
        box-shadow: none;
    }

    .proof-row input,
    .proof-preview,
    .proof-regex-preview,
    .proof-rule-note {
        border-color: var(--color-border);
        background: var(--color-surface);
        color: var(--color-text);
        border-radius: var(--radius-sm);
    }

    .proof-row input:focus {
        border-color: var(--color-accent);
        box-shadow: var(--focus-ring);
    }

    .proof-preview-head,
    .proof-regex-head {
        background: var(--color-surface-soft);
        color: var(--color-text-soft);
    }

    .proof-preview-head span,
    .proof-preview-row div,
    .proof-preview-row,
    .proof-regex-head span,
    .proof-regex-row > span,
    .proof-regex-row {
        border-color: var(--color-border);
    }

    .proof-preview-row,
    .proof-regex-row {
        color: var(--color-text-soft);
    }

    .proof-preview-row.volume {
        background: var(--color-surface-soft);
        color: var(--color-text);
        box-shadow: 0 1px 0 var(--color-border);
    }

    .proof-preview-row.volume .cell-changed {
        background: var(--color-accent-quiet);
    }

    .proof-preview-row .sequence-broken {
        background: var(--color-danger-soft);
        color: var(--color-danger);
    }

    .proof-preview-row .cell-changed {
        background: var(--color-accent-quiet);
        color: var(--color-accent-deep);
    }

    .proof-check-list {
        border-color: var(--color-border);
        background: var(--color-surface);
        border-radius: var(--radius-sm);
    }

    .proof-footer {
        color: var(--color-accent-deep);
    }

    .sidebar-mask {
        background: var(--color-overlay);
    }

    .toc-count {
        color: var(--color-muted);
    }

    .editor-wrapper {
        background: var(--color-surface);
    }

    .loading {
        background: var(--color-surface);
        color: var(--color-muted);
    }

    .dialog-overlay,
    .modal-overlay {
        background: var(--color-overlay);
    }

    .dialog,
    .modal-content {
        background: var(--color-surface);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-lg);
        box-shadow: var(--shadow-pop);
        color: var(--color-text);
    }

    .dialog {
        min-width: 340px;
        padding: 24px;
    }

    .dialog-header,
    .find-title {
        color: var(--color-text);
        letter-spacing: 0.01em;
    }

    .dialog-content,
    .set-row label,
    .sec-title {
        color: var(--color-text-soft);
    }

    .p-header,
    .find-header {
        background: var(--color-surface-soft);
        border-bottom: 1px solid var(--color-border);
    }

    .set-row input,
    .set-row textarea,
    .epub-input-small,
    .epub-textarea {
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface);
        color: var(--color-text);
        transition:
            border-color var(--transition-fast),
            box-shadow var(--transition-fast),
            background var(--transition-fast);
    }

    .set-row input:focus,
    .set-row textarea:focus,
    .epub-input-small:focus,
    .epub-textarea:focus {
        outline: none;
        border-color: var(--color-accent);
        box-shadow: var(--focus-ring);
        background: var(--color-surface);
    }

    .epub-cover-preview {
        border-color: var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface-soft);
    }

    .epub-cover-preview:hover {
        border-color: var(--color-accent);
        background: var(--color-accent-quiet);
        box-shadow: var(--shadow-sm);
    }

    .check-sec {
        border-bottom: 1px solid var(--color-border);
    }

    .err-tag {
        background: var(--color-danger-soft);
        border-color: color-mix(in srgb, var(--color-danger) 22%, transparent);
        border-radius: var(--radius-sm);
        color: var(--color-danger);
    }

    .err-tag:hover {
        background: color-mix(
            in srgb,
            var(--color-danger) 8%,
            var(--color-danger-soft)
        );
        border-color: color-mix(in srgb, var(--color-danger) 38%, transparent);
    }

    .err-tag-msg {
        color: var(--color-danger);
        font-family: var(--font-code);
    }

    .icon-close {
        width: 30px;
        height: 30px;
        min-width: 30px;
        border-radius: 999px;
        color: var(--color-muted);
        box-shadow: none;
    }

    .icon-close:hover {
        background: var(--color-danger-soft);
        color: var(--color-danger);
    }

    .epub-modal-footer button,
    .dialog-actions .btn,
    .btn-small {
        height: 38px;
        border-radius: var(--radius-sm);
    }

    .scroll-p::-webkit-scrollbar-thumb {
        background: var(--color-border-strong);
        border-radius: 999px;
    }

    .proof-row :global(.custom-select),
    .set-row :global(.custom-select) {
        flex: 1 1 auto;
        min-width: 0;
    }

    @media (max-width: 768px) {
        .proof-panel {
            position: absolute;
            inset: 0 0 0 auto;
            width: min(92vw, 400px);
            max-width: 92vw;
            z-index: 80;
        }
    }

    /* ——— 手机（安卓壳里从书库进来的 TXT 编辑器） ———

       页面里的 isMobile 只在挂载时按 innerWidth < 768 判一次，负责
       「打开时先收起侧栏」；布局本身全靠下面这些规则。

       两条必须修的：
       1. .sidebar-mask 只有背景色，没有任何定位 —— 它在 .main-body 这个
          flex 里是个空 div，宽度 0，点不到。手机上侧栏一开就把 390px 里的
          280px 吃掉，编辑器只剩一条缝，而且没有任何东西能把它关掉。
       2. 工具栏 9 个按钮、gap 8px、按钮 38px，总宽 424px > 390px，右边的
          校对/设置直接被裁掉。 */
    :global(
        :root[data-tepub-layout="phone"] .app-container .main-body .sidebar-mask
    ) {
        position: absolute;
        inset: 0;
        z-index: 40;
        border: 0;
        padding: 0;
    }

    /* 侧栏改成覆盖在编辑器之上，而不是把编辑器挤窄。
       .sidebar 由 ChapterSidebar.svelte 渲染，带的是那个组件的作用域属性，
       所以整条要包在 :global() 里。 */
    :global(:root[data-tepub-layout="phone"] .main-body > .sidebar) {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        z-index: 50;
        width: min(84vw, 320px);
        box-shadow: var(--shadow-pop);
    }

    /* 目录行抬到 44px：桌面是 30px 上下，手指按不准相邻的两行 */
    :global(
        :root[data-tepub-layout="phone"]
            .main-body
            > .sidebar
            :is(button, .toc-item, .vol-title)
    ) {
        min-height: 44px;
    }

    :global(:root[data-tepub-layout="phone"]) .app-container {
        /* 手机外壳已由 app.css 压成填满剩余区域；100vh 会多算一条底部导航 */
        height: 100%;
    }

    /* 工具栏：9 个图标按钮在 390px 上放不下。不动 DOM，只把 gap 和最小宽度
       收到刚好能放下 —— 这类工具条的按钮全是图标，压缩宽度不损可读性，
       但保留 40px 高度以免点不中。 */
    :global(:root[data-tepub-layout="phone"] .app-container .toolbar) {
        height: auto;
        min-height: 48px;
        padding: calc(4px + var(--safe-top)) 6px 4px;
        gap: 4px;
    }

    :global(:root[data-tepub-layout="phone"] .app-container)
        :global(.btn-group),
    :global(:root[data-tepub-layout="phone"] .app-container)
        :global(.toolbar-tail) {
        gap: 4px;
    }

    /* 高度必须和 min-height 成对写：app.css 的原子按钮组
       （.btn / .btn-secondary / .epub-cancel …）带着
       `min-height: var(--control-height)`，手机下是 44px，而 min-height
       优先级高于 height —— 只写 height: 40px 的结果是同一行里 7 个按钮
       44px、2 个 40px，底边参差；「制作 EPUB」弹窗里「高级选项」比
       「开始制作」高出 4px，呈台阶状。
       两边都按触控尺寸 44px 钉死：40px 本来也低于 --tap-target，
       而整条工具栏只因此高 4px。 */
    :global(:root[data-tepub-layout="phone"] .app-container) :global(button) {
        min-width: 36px;
        height: var(--tap-target);
        min-height: var(--tap-target);
    }

    /* 工具栏按钮同时命中全局 button 的 `padding: 0 14px`：内容只有 20px 图标，
       左右各 14px 把每个按钮撑到 48px，9 个按钮 = 432px + 间距，390px 的屏
       放不下，右侧三个（查找 / 校对 / 设置）整颗被推出视口。图标按钮不需要
       横向内边距，宽度交给 min-width 保底。
       这里只作用于工具栏内部的按钮，正文与其他按钮不受影响。 */
    :global(:root[data-tepub-layout="phone"] .app-container .toolbar button) {
        padding: 0;
        min-width: 34px;
    }

    /* 320px 级别的窄屏（iPhone SE 一代 / 老安卓）：9×34 + 8×4 + 内边距 = 350，
       还是多出 30px，右侧「设置」被推出屏幕。这类宽度只在手机上出现，
       再用一层宽度收窄 —— 桌面 1280px 永远命不中，不会影响电脑版。 */
    @media (max-width: 360px) {
        :global(:root[data-tepub-layout="phone"] .app-container .toolbar) {
            padding-left: 4px;
            padding-right: 4px;
            gap: 2px;
        }

        :global(:root[data-tepub-layout="phone"] .app-container)
            :global(.btn-group),
        :global(:root[data-tepub-layout="phone"] .app-container)
            :global(.toolbar-tail) {
            gap: 2px;
        }

        :global(
            :root[data-tepub-layout="phone"] .app-container .toolbar button
        ) {
            min-width: 30px;
        }
    }

    /* 编辑器正文：手机上左右各 20px 的内边距等于每行白扔四个字 */
    :global(:root[data-tepub-layout="phone"] .app-container .editor-wrapper) {
        min-height: 0;
    }
</style>
