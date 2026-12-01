# 界面配色

工具箱 → 设置 → 通用中，界面主题控制「跟随系统 / 浅色 / 深色」，配色方案控制「暖灰 / 经典」。两个设置独立保存；旧设置没有 `uiPalette` 或值无效时使用暖灰。历史 `uiTheme: "classic" | "modern"` 仍迁移为浅色，不代表选择经典配色。

## 同步约定

- `src/lib/appSettings.ts` 中的 `PALETTE_CANVAS_COLORS` 定义四种窗口画布颜色；`applyAppearance` 同时应用主题和配色。兼容入口 `applyTheme` 保持当前配色。
- `src/app.css` 使用 `data-theme` 和 `data-palette` 选择 token。经典色板仅还原颜色，不恢复已移除的渐变或装饰。
- `src/app.html` 在应用加载前读取桌面、Web 访客或 Web 账号对应作用域的设置。其 `PALETTE_CANVAS`、首帧兜底 CSS 必须与运行时色表和 `--color-canvas` 保持一致。
- 仅切换配色也派发 `tepub-theme-resolved`，事件 detail 仍是 `light | dark`，保持现有调用方兼容。跨窗口通过原有 storage 事件同步。
- 二级 Tauri 窗口创建时即使用当前主题和配色的背景。运行时同步窗口主题与背景，以及浏览器 `theme-color`。

## 已知边界

原生启动阶段无法读取 WebView 的 localStorage，所以 Rust 按系统深浅主题使用默认暖灰。用户显式选择了与系统相反的深浅色，或选择经典配色时，WebView 接管前可能短暂出现系统主题下的暖灰；HTML 首帧随后应用已保存的配色。未增加原生设置镜像文件。

Android splash 是静态暖灰资源，切换经典配色不会改变启动图。阅读器独立预设、`epubPaperTheme.ts` 中的书页深色常量均保持原有行为；原书预设的全局 token 和 iframe 脚注颜色随配色刷新，书籍自身样式仍由原有书页适配规则控制。

## 验证

自动测试覆盖默认值、非法值、保存读取、四种配色组合、兼容入口、仅配色变化的通知，以及桌面 / Web 访客 / Web 账号的 HTML 首帧背景和主题迁移。

维护时运行 `pnpm test`、`pnpm check`、`pnpm check:i18n`、`pnpm build`，并在 `src-tauri` 运行 `cargo check`。交互检查四种组合、刷新或重启后的保留、跟随系统、跨窗口同步和二级窗口初始配色。手机深色下的控件高度仍应为 44px。

2026-12-01 验证结果：353 项单元测试全部通过，Svelte 检查为 0 错误 / 0 警告，国际化检查、前端生产构建、Rust 检查通过。Chromium 和 Windows Tauri WebView2 均验证四种组合、刷新保留和跟随系统；另验证了 Web 账号作用域及跨标签同步、Tauri 二级窗口及跨窗口同步、完整进程重启后保留经典深色、原书预设和 iframe 脚注跟随配色、独立暗夜预设不变。手机经典深色控件高度为 44px。

桌面验证使用独立 WebView 数据目录。现有依赖的 Rust Tauri 2.12.5 与前端 API 2.9.1 会在 dev 启动时报告版本不匹配，但本次实际编译和上述窗口行为检查通过。未调整依赖版本；未进行原生窗口创建至 WebView 首帧之间的逐帧录像测量。
