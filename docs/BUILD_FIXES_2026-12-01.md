# 2026-12-01 Android / Actions 构建修复

核对的远端记录：[Release #46656510128](https://github.com/YGHFv/TEpub-Editor/actions/runs/46656510128)，提交 `a5ecb81`。Android arm64 失败；Windows x64/arm64、Linux x64/arm64、macOS universal 与质量检查均成功。

## 原因和修复

- **Android 命令参数错误。** Tauri CLI 2.12.6 的 `--apk` / `--aab` 是布尔开关。旧命令 `--apk true --aab false` 报 `unexpected argument 'true' found`，没有进入编译。改为 `--apk --ci`；单独指定 `--apk` 就不会生成 AAB。
- **Android Gradle 模板版本混用。** `tauri android init` 会更新 `BuildTask.kt`，但保留已存在的 `RustPlugin.kt`。新版任务通过 `ExecOperations` 执行命令，要求插件提供 `projectDir`。同步这两个文件至当前 CLI 模板，并在 CI 初始化后检查 `buildSrc` 是否发生未提交的模板漂移。
- **Windows 上 Kotlin 跨盘缓存报错。** Cargo registry 在 C 盘、工作区在 E 盘时，Kotlin 1.9 增量编译器无法将路径相对化。旧的 `settings.gradle` 修改 `StartParameter.projectProperties` 未生效，实测出现 `this and base files have different roots` 并退回非 daemon 编译。改为在 `gradle.properties` 中设置 `kotlin.incremental=false`，让配置在插件加载前生效。Gradle 的任务缓存仍保留，源码变化后的 Kotlin 编译不再使用增量缓存。
- **桌面端干净检出的 TypeScript 配置警告。** `vite build` 加载配置时，`.svelte-kit/tsconfig.json` 尚未生成。Tauri/Web 的构建脚本都先执行 `svelte-kit sync`，不再依赖此前是否运行过类型检查。
- **Actions 运行时弃用。** 将 checkout、setup-node、pnpm/action-setup、setup-java、cache、upload-artifact 更新到已确认使用 Node 24 的主版本；同步四条工作流中的对应引用。
- **Android Rust 警告。** 启动窗口配置的可变绑定及桌面外观读取函数仅在相应平台编译，消除移动端的 unused-mut/dead-code 警告。

## 保留的非阻断提示

现有应用标识 `com.tepubeditor.app` 的 `.app` 后缀会触发 Tauri 建议性警告。修改标识会影响应用身份、数据目录和 Android 升级兼容性，本次保留。Vite 的大 chunk 提示和依赖中的 Android/Gradle 弃用提示也不表示构建失败，不通过隐藏警告或提高阈值来掩盖。

质量检查日志中的 `bad.epub Error: window failed` 来自有意模拟失败的前端测试；该测试验证单个文件失败后仍可继续打开其他文件，远端测试结果为通过。

## 验证

- `pnpm check:tauri`：核心及插件的 JavaScript/Rust 版本检查通过。
- `pnpm check`：0 错误、0 警告。
- `pnpm test`：36 个文件、363 项测试通过。
- `pnpm build` / `pnpm build:web`：通过；不再出现缺少 `.svelte-kit/tsconfig.json` 的警告。
- Windows `cargo check --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --locked`：通过。
- `pnpm tauri android init --ci --skip-targets-install`：修复后的 `buildSrc` 文件哈希保持不变。
- Android Kotlin 强制重编译及 `testArm64DebugUnitTest`：91 个任务执行成功，2 项 JUnit 测试通过；没有 `Daemon compilation failed` / `different roots` 错误。
- Android arm64 完整 release 构建：生成 `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`；`aapt2` 确认版本为 `1.4.0`、ABI 仅 `arm64-v8a`，`zipalign -c -p 4` 通过。
- Actionlint 1.7.12、修改的 JSON/YAML 的 Prettier 检查通过。

本地 APK 为升版前的未签名构建验证产物，发布签名仍由 Actions 使用仓库配置完成。Linux/macOS 的成功结论来自上述原始远端运行，新配置的远端结果以新版本 Actions 为准。

## v1.4.1 发布

本次修复随补丁版本 `1.4.1` 提交。同步更新 `package.json`、`Cargo.toml`、`Cargo.lock`、`tauri.conf.json` 和三种语言 README 的版本徽标。推送 `main` 和 `v1.4.1` 标签，由标签触发 Release 工作流，生成新的草稿发行版及安装包；分支推送同时触发 Web、Pages 和 Docker 工作流。
