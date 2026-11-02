<script lang="ts">
    import { onMount } from "svelte";
    import { goto } from "$app/navigation";
    import { buildMobileRoute, cacheBrowserFileStable } from "$lib/mobileFlow";
    import { platform } from "$lib/platform";
    import { APP_VERSION } from "$lib/appVersion";
    import {
        loadAppSettings,
        saveAppSettings,
        type GlobalAppSettings,
    } from "$lib/appSettings";
    import {
        initializeI18n,
        localizeUiData,
        t,
        UI_LANGUAGE_OPTIONS,
        type UiLanguagePreference,
    } from "$lib/i18n.svelte";

    interface MobileModule {
        title: string;
        kicker: string;
        description: string;
        accent: string;
        icon: "make" | "decrypt" | "edit";
        accept: string;
        route: string;
        fallbackExt: string;
    }

    type MobileTab = "home" | "config" | "about";

    // 版本号来自 package.json（构建期注入，见 $lib/appVersion）。
    // 原先这里写死 "0.6.1"，之后每次升版都没人改，界面一直报着旧号。
    const appVersion = APP_VERSION;
    const appIconUrl = new URL(
        "../../../src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher.png",
        import.meta.url,
    ).href;
    const developerUrl = "https://github.com/YGHFv";

    const modules: MobileModule[] = [
        {
            title: "制作 EPUB",
            kicker: "TXT / HTML / MD",
            description: "选择文本后进入目录预览、正则调整和制作流程。",
            accent: "var(--color-accent)",
            icon: "make",
            accept: ".txt,.md,.html,.htm,.xhtml",
            route: "/mobile/make",
            fallbackExt: "txt",
        },
        {
            title: "解密 EPUB",
            kicker: "伪加密 / 路径修复",
            description: "选择 EPUB 后清理异常结构，再导出干净副本。",
            accent: "var(--color-accent)",
            icon: "decrypt",
            accept: ".epub",
            route: "/mobile/decrypt",
            fallbackExt: "epub",
        },
        {
            title: "编辑 EPUB",
            kicker: "元数据 / 文件结构",
            description: "先编辑书名、封面等元数据，再进入内部文件结构。",
            accent: "var(--color-accent)",
            icon: "edit",
            accept: ".epub",
            route: "/mobile/metadata",
            fallbackExt: "epub",
        },
    ];

    const aboutLinks = [
        {
            title: "鸣谢人员",
            description: "查看参与项目开发、测试与支持的人员名单",
            href: "https://github.com/YGHFv/TEpub-Editor/graphs/contributors",
        },
        {
            title: "GitHub 仓库",
            description: "查看源码、问题反馈与发布版本",
            href: "https://github.com/YGHFv/TEpub-Editor",
        },
        {
            title: "爱发电赞助",
            description: "支持后续开发和维护",
            href: "https://afdian.com/",
        },
    ];

    let makeInputEl: HTMLInputElement | null = null;
    let decryptInputEl: HTMLInputElement | null = null;
    let editInputEl: HTMLInputElement | null = null;
    let busy = false;
    let pickToken = 0;
    let activeTab: MobileTab = "home";
    let status = "点击功能入口后直接选择文件。";
    let appSettings: GlobalAppSettings = loadAppSettings();

    $: localizedModules = localizeUiData(modules);
    $: localizedAboutLinks = localizeUiData(aboutLinks);
    $: languageOptions = UI_LANGUAGE_OPTIONS.map((option) => ({
        ...option,
        label: t(option.label),
    }));

    $: pageTitle =
        activeTab === "home"
            ? "TEpub Editor"
            : activeTab === "config"
              ? "配置"
              : "";
    $: showHeader = activeTab !== "about";
    $: pageSubtitle = "";

    function inputFor(route: string) {
        if (route === "/mobile/make") return makeInputEl;
        if (route === "/mobile/decrypt") return decryptInputEl;
        return editInputEl;
    }

    function openPicker(item: MobileModule) {
        if (busy) return;
        inputFor(item.route)?.click();
    }

    function setTab(tab: MobileTab) {
        activeTab = tab;
    }

    async function openExternal(href?: string) {
        if (!href) return;
        try {
            await platform.openExternal(href);
        } catch {
            window.open(href, "_blank", "noopener,noreferrer");
        }
    }

    async function handlePick(item: MobileModule, event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        input.value = "";
        if (!file) return;

        const token = ++pickToken;
        try {
            busy = true;
            status = t("正在导入 {name}...", { name: file.name });
            const cachedPath = await cacheBrowserFileStable(
                file,
                item.fallbackExt,
            );
            if (token !== pickToken) return;
            busy = false;
            await goto(
                buildMobileRoute(item.route, {
                    path: cachedPath,
                    name: file.name,
                }),
            );
        } catch (err) {
            if (token !== pickToken) return;
            status = t("导入文件失败");
            await platform.message(t("导入文件失败：{error}", { error: err }), {
                title: t(item.title),
                kind: "error",
            });
        } finally {
            if (token === pickToken) busy = false;
        }
    }

    function setUiLanguage(value: string) {
        if (
            value !== "auto" &&
            value !== "zh-CN" &&
            value !== "zh-TW" &&
            value !== "en"
        ) {
            return;
        }
        appSettings = saveAppSettings({
            ...appSettings,
            uiLanguage: value as UiLanguagePreference,
        });
        initializeI18n(appSettings.uiLanguage);
    }

    onMount(() => {
        if (platform.isWeb) {
            window.location.replace("/");
        }
    });
</script>

<svelte:head>
    <title>TEpub-Editor</title>
</svelte:head>

<main class:about-mode={activeTab === "about"} class="mobile-shell">
    <input
        bind:this={makeInputEl}
        class="file-input"
        type="file"
        accept={modules[0].accept}
        on:change={(event) => handlePick(modules[0], event)}
    />
    <input
        bind:this={decryptInputEl}
        class="file-input"
        type="file"
        accept={modules[1].accept}
        on:change={(event) => handlePick(modules[1], event)}
    />
    <input
        bind:this={editInputEl}
        class="file-input"
        type="file"
        accept={modules[2].accept}
        on:change={(event) => handlePick(modules[2], event)}
    />

    <section class:about-screen={activeTab === "about"} class="screen">
        {#if showHeader}
            <header class="page-head">
                <h1>{pageTitle}</h1>
                {#if pageSubtitle}<small>{pageSubtitle}</small>{/if}
            </header>
        {/if}

        {#if activeTab === "home"}
            <nav class="entry-list" aria-label="功能入口">
                {#each localizedModules as item}
                    <button
                        class="entry-card"
                        type="button"
                        style={`--accent:${item.accent}`}
                        on:click={() => openPicker(item)}
                        disabled={busy}
                    >
                        <span class="entry-icon" aria-hidden="true">
                            {#if item.icon === "make"}
                                <svg viewBox="0 0 24 24"
                                    ><path d="M6 4h8l4 4v12H6z"></path><path
                                        d="M14 4v5h5"
                                    ></path><path d="M9 13h6M9 16h4"
                                    ></path></svg
                                >
                            {:else if item.icon === "decrypt"}
                                <svg viewBox="0 0 24 24"
                                    ><path d="M7 11V8a5 5 0 0 1 10 0v3"
                                    ></path><path d="M6 11h12v9H6z"></path><path
                                        d="M12 15v2"
                                    ></path></svg
                                >
                            {:else}
                                <svg viewBox="0 0 24 24"
                                    ><path d="M5 5h14v14H5z"></path><path
                                        d="M9 9h6M9 12h6M9 15h3"
                                    ></path></svg
                                >
                            {/if}
                        </span>
                        <span>{item.kicker}</span>
                        <strong>{item.title}</strong>
                        <small>{item.description}</small>
                    </button>
                {/each}
            </nav>
        {:else if activeTab === "config"}
            <section class="config-page">
                <div class="settings-card hero-setting">
                    <div>
                        <span>界面风格</span>
                        <strong>澎湃新 UI</strong>
                        <small
                            >入口页使用大圆角卡片和贴底导航；功能流程保持原有稳定逻辑。</small
                        >
                    </div>
                    <span class="setting-orb" aria-hidden="true"></span>
                </div>
                <label class="settings-card language-setting">
                    <span class="language-copy">
                        <span>界面语言</span>
                        <strong
                            >{languageOptions.find(
                                (option) =>
                                    option.value === appSettings.uiLanguage,
                            )?.label}</strong
                        >
                        <small
                            >跟随系统时会自动读取设备或浏览器语言；也可以在这里手动切换。</small
                        >
                    </span>
                    <select
                        value={appSettings.uiLanguage}
                        aria-label="界面语言"
                        on:change={(event) =>
                            setUiLanguage(event.currentTarget.value)}
                    >
                        {#each languageOptions as option}
                            <option value={option.value}>{option.label}</option>
                        {/each}
                    </select>
                </label>
            </section>
        {:else}
            <section class="about-page">
                <div class="brand-block">
                    <div class="app-icon" aria-hidden="true">
                        <img src={appIconUrl} alt="" />
                    </div>
                    <h2>TEpub Editor</h2>
                    <p>{appVersion}-mobile-release</p>
                </div>

                <button
                    class="developer-card"
                    type="button"
                    on:click={() => openExternal(developerUrl)}
                >
                    <img src="https://github.com/YGHFv.png" alt="" />
                    <span>
                        <strong>源谷绘</strong>
                        <small>@YGHFv</small>
                    </span>
                    <i aria-hidden="true">
                        <svg viewBox="0 0 24 24"
                            ><path d="M9 5l7 7-7 7"></path></svg
                        >
                    </i>
                </button>

                <div class="about-list" aria-label="关于链接">
                    {#each localizedAboutLinks as item}
                        <button
                            class="about-row"
                            type="button"
                            on:click={() => openExternal(item.href)}
                        >
                            <span>
                                <strong>{item.title}</strong>
                                <small>{item.description}</small>
                            </span>
                            <i aria-hidden="true">
                                <svg viewBox="0 0 24 24"
                                    ><path d="M9 5l7 7-7 7"></path></svg
                                >
                            </i>
                        </button>
                    {/each}
                </div>
            </section>
        {/if}
    </section>

    <nav class="bottom-tabs" aria-label="底部导航">
        <button
            class:active={activeTab === "home"}
            type="button"
            on:click={() => setTab("home")}
        >
            <svg viewBox="0 0 24 24" aria-hidden="true"
                ><path d="M4 11.5 12 4l8 7.5V20h-5v-6H9v6H4z"></path></svg
            >
            <span>主页</span>
        </button>
        <button
            class:active={activeTab === "config"}
            type="button"
            on:click={() => setTab("config")}
        >
            <svg viewBox="0 0 24 24" aria-hidden="true"
                ><path d="M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8z"></path><path
                    d="M4 12h2m12 0h2M12 4v2m0 12v2M6.6 6.6 8 8m8 8 1.4 1.4M17.4 6.6 16 8m-8 8-1.4 1.4"
                ></path></svg
            >
            <span>配置</span>
        </button>
        <button
            class:active={activeTab === "about"}
            type="button"
            on:click={() => setTab("about")}
        >
            <svg viewBox="0 0 24 24" aria-hidden="true"
                ><circle cx="12" cy="12" r="9"></circle><path d="M12 10v7"
                ></path><path d="M12 7h.01"></path></svg
            >
            <span>关于</span>
        </button>
    </nav>
</main>

<style>
    :global(html),
    :global(body) {
        background: var(--color-canvas);
    }

    .file-input {
        position: fixed;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
    }

    .mobile-shell {
        --text: var(--color-text);
        --muted: var(--color-muted);
        --card: var(--color-surface-raised);
        --line: var(--color-border);
        position: relative;
        overflow-x: hidden;
        min-height: 100vh;
        box-sizing: border-box;
        color: var(--text);
        background: var(--color-canvas);
    }

    .screen {
        position: relative;
        z-index: 1;
        min-height: 100vh;
        box-sizing: border-box;
        max-width: 780px;
        margin: 0 auto;
        padding: max(46px, calc(var(--safe-top) + 28px)) 18px
            calc(96px + var(--safe-bottom));
    }

    .screen.about-screen {
        padding-top: max(18px, var(--safe-top));
    }

    .page-head {
        display: grid;
        gap: 8px;
        padding: 14px 0 26px;
    }

    .page-head h1,
    .page-head small {
        margin: 0;
    }

    .page-head h1 {
        font-size: 34px;
        line-height: 1.15;
        letter-spacing: -0.5px;
    }

    .page-head small {
        color: var(--muted);
        font-size: 13px;
        line-height: 1.45;
    }

    .entry-list,
    .config-page,
    .about-list {
        display: grid;
        gap: 12px;
    }

    .entry-card {
        min-height: 112px;
        display: grid;
        grid-template-columns: 52px minmax(0, 1fr);
        grid-template-areas:
            "icon kicker"
            "icon title"
            "icon desc";
        align-content: center;
        gap: 8px;
        box-sizing: border-box;
        padding: 18px;
        border: 1px solid var(--line);
        border-radius: var(--radius-lg);
        background: var(--card);
        color: inherit;
        text-align: left;
        box-shadow: var(--shadow-xs);
    }

    .entry-card:disabled {
        opacity: 0.7;
    }

    .entry-icon {
        grid-area: icon;
        width: 44px;
        height: 44px;
        display: grid;
        place-items: center;
        align-self: center;
        border-radius: var(--radius-lg);
        box-shadow: inset 0 0 0 1px var(--color-border);
        color: var(--color-text-soft);
        background: var(--color-surface-soft);
    }

    .entry-icon svg,
    .bottom-tabs svg,
    .developer-card svg,
    .about-row svg {
        width: 24px;
        height: 24px;
        fill: none;
        stroke: currentColor;
        stroke-width: 2;
        stroke-linecap: round;
        stroke-linejoin: round;
    }

    .entry-card > span:not(.entry-icon) {
        grid-area: kicker;
        color: var(--accent);
        font-size: 12px;
        font-weight: 900;
    }

    .entry-card strong {
        grid-area: title;
        font-size: 22px;
        line-height: 1.2;
    }

    .entry-card small {
        grid-area: desc;
        color: var(--muted);
        font-size: 13px;
        line-height: 1.45;
    }

    .settings-card {
        border: 1px solid var(--line);
        background: var(--card);
        color: inherit;
        box-shadow: var(--shadow-xs);
    }

    .settings-card {
        display: flex;
        justify-content: space-between;
        gap: 16px;
        align-items: center;
        padding: 18px;
        border-radius: var(--radius-lg);
    }

    .settings-card div {
        display: grid;
        gap: 6px;
    }

    .settings-card span {
        color: var(--color-accent);
        font-size: 12px;
        font-weight: 900;
    }

    .language-setting {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(132px, 0.55fr);
    }

    .language-copy {
        color: inherit !important;
        font-size: inherit !important;
        font-weight: inherit !important;
    }

    .language-setting select {
        width: 100%;
        min-width: 0;
        border: 1px solid var(--color-border);
        border-radius: 12px;
        padding: 11px 34px 11px 12px;
        background: var(--color-surface-soft);
        color: var(--text);
        font: inherit;
        font-size: 14px;
        font-weight: 750;
    }

    .settings-card strong {
        font-size: 20px;
    }

    .settings-card small {
        color: var(--muted);
        font-size: 13px;
        line-height: 1.45;
    }

    .setting-orb {
        width: 44px;
        height: 44px;
        flex: 0 0 auto;
        border-radius: var(--radius-lg);
        box-shadow: inset 0 0 0 1px var(--color-border);
        background: var(--color-accent-soft);
    }

    .about-page {
        display: grid;
        gap: 24px;
    }

    .brand-block {
        display: grid;
        justify-items: center;
        gap: 12px;
        padding-top: 168px;
        text-align: center;
    }

    .app-icon {
        width: 96px;
        height: 96px;
        display: grid;
        place-items: center;
        border-radius: var(--radius-lg);
        background: var(--color-surface-raised);
        box-shadow: var(--shadow-sm);
        overflow: hidden;
    }

    .app-icon img {
        width: 100%;
        height: 100%;
        object-fit: contain;
    }

    .brand-block h2 {
        margin: 0;
        color: var(--color-text);
        font-family: Georgia, "Times New Roman", serif;
        font-size: 40px;
        line-height: 1;
    }

    .brand-block p {
        margin: 0;
        color: var(--color-text-soft);
        font-size: 15px;
        font-weight: 700;
    }

    .developer-card {
        min-height: 88px;
        display: flex;
        align-items: center;
        gap: 18px;
        margin-top: 38px;
        border: 0;
        border-radius: var(--radius-lg);
        padding: 16px 20px;
        background: var(--color-surface-raised);
        color: inherit;
        text-align: left;
        box-shadow: var(--shadow-sm);
    }

    .developer-card img {
        width: 58px;
        height: 58px;
        border-radius: 50%;
        object-fit: cover;
        background: var(--color-surface-soft);
    }

    .developer-card span {
        display: grid;
        gap: 6px;
        min-width: 0;
    }

    .about-row span {
        display: grid;
        gap: 4px;
        min-width: 0;
    }

    .developer-card strong {
        color: var(--color-text);
        font-size: 20px;
        font-weight: 900;
        line-height: 1.2;
    }

    .developer-card small {
        color: var(--color-muted);
        font-size: 14px;
        font-weight: 700;
        line-height: 1.35;
    }

    .about-row strong {
        color: var(--color-text);
        font-size: 18px;
        font-weight: 850;
        line-height: 1.15;
    }

    .about-row small {
        overflow: hidden;
        color: var(--color-muted);
        font-size: 13px;
        font-weight: 650;
        line-height: 1.25;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .developer-card i,
    .about-row i {
        width: 28px;
        height: 28px;
        display: grid;
        place-items: center;
        flex: 0 0 auto;
        margin-left: auto;
        color: var(--color-muted);
    }

    .developer-card i svg,
    .about-row i svg {
        width: 26px;
        height: 26px;
        stroke-width: 2.5;
    }

    .about-list {
        display: grid;
        gap: 0;
        overflow: hidden;
        border-radius: var(--radius-lg);
        background: var(--color-surface-raised);
        box-shadow: var(--shadow-sm);
    }

    .about-row {
        min-height: 70px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        border: 0;
        padding: 12px 20px;
        background: transparent;
        color: inherit;
        text-align: left;
    }

    .about-row + .about-row {
        margin-top: 1px;
    }

    .bottom-tabs {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 10;
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        box-sizing: border-box;
        padding: 6px 16px max(4px, var(--safe-bottom));
        border-top: 0;
        background: var(--color-surface-raised);
        box-shadow: inset 0 1px 0 var(--color-border);
    }

    .bottom-tabs button {
        min-height: 56px;
        display: grid;
        place-items: center;
        gap: 3px;
        border: 0;
        border-radius: var(--radius-lg);
        background: transparent;
        color: var(--color-muted);
        font-weight: 900;
    }

    .bottom-tabs button.active {
        color: var(--color-accent);
        background: transparent;
    }

    .bottom-tabs svg {
        width: 25px;
        height: 25px;
        stroke-width: 2.5;
    }

    .bottom-tabs span {
        font-size: 12px;
    }

    button {
        font: inherit;
        -webkit-tap-highlight-color: transparent;
    }

    @media (min-width: 720px) {
        .screen {
            max-width: 760px;
            padding-left: 24px;
            padding-right: 24px;
        }

        .entry-list {
            grid-template-columns: repeat(2, minmax(0, 1fr));
        }

        .bottom-tabs {
            left: 0;
            right: 0;
            width: 100%;
            transform: none;
        }
    }
</style>
