# 界面配色

工具箱 → 设置 → 通用中，界面主题控制「跟随系统 / 浅色 / 深色」，配色方案控制「暖灰 / 经典」。两个设置独立保存；旧设置没有 `uiPalette` 或值无效时使用暖灰。历史 `uiTheme: "classic" | "modern"` 仍迁移为浅色，不代表选择经典配色。

## 同步约定

- `src/lib/appSettings.ts` 中的 `PALETTE_CANVAS_COLORS` 定义四种窗口画布颜色；`applyAppearance` 同时应用主题和配色。兼容入口 `applyTheme` 保持当前配色。
- `src/app.css` 使用 `data-theme` 和 `data-palette` 选择 token。经典色板仅还原颜色，不恢复已移除的渐变或装饰。
- `src/app.html` 在应用加载前读取桌面、Web 访客或 Web 账号对应作用域的设置。其 `PALETTE_CANVAS`、首帧兜底 CSS 必须与运行时色表和 `--color-canvas` 保持一致。
- 仅切换配色也派发 `tepub-theme-resolved`，事件 detail 仍是 `light | dark`，保持现有调用方兼容。跨窗口通过原有 storage 事件同步。
- 二级 Tauri 窗口创建时即使用当前主题和配色的背景。“跟随系统”向原生传递空主题，保持 OS 跟随，不能固定为当时解析出的 light/dark。运行时同步窗口主题与背景，以及浏览器 `theme-color`。

## 原生启动

桌面端通过 `sync_window_appearance` 将 `uiTheme` / `uiPalette` 原子写入应用配置目录的 `appearance.json`，不包含其他设置或 API 密钥。同步请求串行执行，快速切换时保留最新请求；重复设置不重写文件，缺失或损坏文件回落默认值。

主窗口在原生创建前设为隐藏，Rust 先读取镜像并设置底色；根布局应用 localStorage 中的偏好、完成原生同步后才显示窗口。因此旧用户首次升级、镜像缺失或偏好与系统相反时，也不会先露出默认色。隐藏 WebView 的动画帧可能暂停，前端使用短定时器兜底；前端加载失败时，原生 8 秒后显示已设底色的窗口，避免留下无法操作的隐藏进程。关闭主窗口到托盘后的 storage 更新不会主动将它弹出。

Android 的 `TepubAndroid.setAppearance` 保存主题偏好和配色到 SharedPreferences，并统一 Activity、WebView、系统栏底色。Android 12+ 使用 `SplashScreen.setSplashScreenTheme` 将六种主题/配色组合的启动样式持久化到系统；system 样式用 `values-night` 自动跟随系统，显式 light/dark 使用固定颜色。Android 12 以下关闭静态启动预览，进入 Activity 时直接使用保存的底色。首次升级尚未同步过 Android 原生偏好的那次冷启动，OS 创建的 splash 仍只能使用旧样式；完成一次同步后后续启动使用保存的样式。

阅读器独立预设、`epubPaperTheme.ts` 中的书页深色常量均保持原有行为；原书预设的全局 token 和 iframe 脚注颜色随配色刷新，书籍自身样式仍由原有书页适配规则控制。

## 依赖约束

Rust Tauri 与前端 API 使用 `~2.12.5`，CLI 使用 `~2.12.6`，保持同一 major/minor。插件分别与其 Rust crate 对齐，插件版本不必等于核心版本。`pnpm check:tauri` 检查已安装包、Cargo.lock 与核心版本范围，发布工作流会执行该检查。升级核心 minor 时须同步更新三者及锁文件。

Android 直接执行 Gradle 前，需要先由当前 Tauri 版本生成 `tauri.settings.gradle` 和 `generated/TauriActivity.kt`，避免沿用旧内核的生命周期接口。`settings.gradle` 对项目与 Cargo Android 库位于不同 Windows 盘符的情况关闭 Kotlin 增量缓存，规避 Kotlin 1.9 的跨盘相对路径错误；同盘和非 Windows 构建保留增量缓存。

## 验证

自动测试覆盖默认值、非法值、保存读取、四种配色组合、兼容入口、仅配色变化的通知，以及桌面 / Web 访客 / Web 账号的 HTML 首帧背景和主题迁移。

维护时运行 `pnpm test`、`pnpm check`、`pnpm check:i18n`、`pnpm check:tauri`、`pnpm build`，并在 `src-tauri` 运行 `cargo check` 和 `cargo test appearance::tests --lib`。Android 执行 `:app:compileArm64DebugKotlin`、`:app:testArm64DebugUnitTest`。交互检查四种组合、刷新或重启后的保留、跟随系统、跨窗口同步和二级窗口初始配色。手机深色下的控件高度仍应为 44px。

2026-12-01 验证结果：353 项单元测试全部通过，Svelte 检查为 0 错误 / 0 警告，国际化检查、前端生产构建、Rust 检查通过。Chromium 和 Windows Tauri WebView2 均验证四种组合、刷新保留和跟随系统；另验证了 Web 账号作用域及跨标签同步、Tauri 二级窗口及跨窗口同步、完整进程重启后保留经典深色、原书预设和 iframe 脚注跟随配色、独立暗夜预设不变。手机经典深色控件高度为 44px。

后续原生启动修复：359 项前端测试通过，新增 2 项 Rust 配色/持久化测试通过；类型检查、国际化检查、生产构建、冻结锁文件安装与依赖一致性检查通过。Tauri dev 启动不再报告依赖版本不匹配。

Windows WebView2 实测：四种组合、系统跟随、跨窗口同步通过；故意阻塞重新创建的主窗口文档请求时，原生窗口保持隐藏并读取正确的深浅主题，放行后分别显示经典深色与暖灰浅色。完整进程重启后，原生主题、CSS 和已保存配色均为经典深色。测试使用独立 WebView 数据目录。

Android arm64 debug 资源、Kotlin/Java 编译与 2 项 JUnit 测试通过，跨盘增量缓存处理验证通过。当前没有 Android 真机或模拟器，本轮未验证设备上的冷启动画面，也未生成完整 APK。首次升级的 OS splash 边界如上所述。
