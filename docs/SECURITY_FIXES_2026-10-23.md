# 安全修复与回归记录

日期：2026-10-23。版本号保持 `1.4.0`，未提交、打标签或发布。

对应修复前审计：`docs/PROJECT_AUDIT_2026-10-23.md`。原审计保留为修复前快照，当前状态以本文为准。

## 已修复

### Web 服务

- 静态请求确认普通文件，目录请求正常走 SPA 回退；文件流错误、HEAD 和客户端断开不再导致服务退出。
- 注册、登录和设置写入在读取请求体后重新载入数据库；设置 / 代理在等待请求体后重新鉴权，避免旧快照覆盖账号及恢复注销令牌。
- 数据库采用同目录唯一临时文件、同步落盘和替换；损坏数据库返回错误，不再静默回退为空库。
- IPv6 / IPv4-mapped IPv6 统一分类，拒绝回环、私网和特殊地址；出站连接使用已验证 DNS 结果，保留 URL、Host 与 TLS SNI。
- AI 与图片请求逐跳检查重定向，跨源重定向移除凭据；图片 / 文字响应流式执行大小限制，不能再先缓冲全部响应才检查。
- 保留 JSON、multipart 生图上传和 gzip / brotli / deflate 解码，新增相应传输回归。
- 无效上游 HTTP 状态不能触发未捕获异常。

### EPUB 文件和编辑一致性

- EPUB 文本 / 二进制读取、写入、批量保存、文件元信息、搜索、新增、删除、重命名及字体删除使用共享受限路径解析。
- 拒绝目录外父路径、绝对路径、盘符、UNC、ADS、保留设备名、末尾点 / 空格和经过符号链接的目标；正常嵌套路径、中文名称和目录内 `../` 相对引用仍可用。
- 编辑会话的批量读取优先使用解压目录，不再读回原始 ZIP 的旧内容；二进制缓存保存真实数据，删除 / 重命名失效关联缓存。
- 批量文件保存预先检查全部路径，不能先写合法项再因恶意项失败。
- OPF 与封面缓存路径也执行目录边界校验；导入解压拒绝符号链接资源。
- 书库索引和指针改为唯一临时文件原子替换，取消先删除旧索引的窗口，并传播写入失败。

### 不可信 EPUB 内容隔离

- 引入 DOMPurify，对预览 / 阅读器渲染副本清洗脚本、事件属性、危险链接、主动嵌入和 nonce。
- 预览 iframe 保留父级 DOM 访问以维持高度测量 / 定位，但移除 `allow-scripts`。书内脚本不会再执行或获得应用 nonce。
- 桌面 CSP 只给清洗后的样式授权，保留 EPUB 排版、字体和背景；原始编辑 / 导出内容不被清洗改写。
- Web 脚注改由父级事件处理，保留脚注弹窗、返回和关闭；点击定位 / 尺寸监听保持既有路径。
- 保留 CSS、样式表链接、字体、blob / asset 图片、SVG 封面、图片 data URL、id 和 `epub:type`；拒绝 data-document 导航。

### 账号降级和依赖

- 本地账号降级仅在开发模式启用；生产 API 故障不会隐式创建本地账号。
- 开发账号使用加盐 PBKDF2-SHA256；旧明文开发账号在成功登录时迁移并保留设置。
- Tauri 升级至锁定 `2.12.5`（Cargo 最低要求 `2.11.1`），ZIP 至 `9.0.5`；适配 ZIP 9 的可失败名称 API。
- rustls `0.23.46`、rustls-webpki `0.103.16`、webpki-roots `1.0.11`，以及 bytes / time 等依赖受控更新。
- Vite `6.4.5`、Svelte `5.57.2`、SvelteKit `2.70.2`、Vitest / coverage `4.1.12`，更新相关兼容范围内的传递依赖。
- 新增 `pnpm test:server`，接入 Web 构建、Pages、Docker 和发行版 CI。

## 回归结果

| 检查 | 结果 |
| --- | --- |
| 前端全量测试（`pnpm exec vitest run --maxWorkers=2`） | 29 个文件、270 个测试全部通过 |
| Web API / 网络安全回归（`pnpm test:server`） | 10 个测试全部通过 |
| Rust 测试（`cargo test --manifest-path src-tauri/Cargo.toml --locked`） | 20 个测试全部通过 |
| `pnpm check` | 0 errors、0 warnings |
| `pnpm build:web` / `pnpm build` | 通过 |
| Tauri 生产模式资源检查 | `cargo check --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --locked` 通过 |
| npm 安全审计 | 从 67 条降至 1 条 low；high / moderate / critical 均为 0 |
| Rust OSV 候选匹配 | Tauri、ZIP、TLS、bytes、time 已无匹配；其他候选见下文 |
| 修改文件格式检查 | Prettier、修改 Rust 文件的 rustfmt、`git diff --check` 通过 |

首次前端全量测试与大规模 Rust 依赖编译、lint 同时运行时，一项字体重计算测试超时；未修改该测试断言或延长时限。控制测试并发为两路后完整通过，最终复跑也通过。

DOMPurify 使用 jsdom 执行 DOM 回归；原 happy-dom 的模拟 Node getter 与当前清洗库不兼容，不能把模拟环境行为误判为浏览器实现。其他存量 happy-dom 测试保留。

## 正常功能验证与行为边界

验证覆盖：普通静态资源 / SPA、注册登录 / 设置同步、multipart 请求序列化、压缩响应、图片与 CSS 资源保留、SVG 封面、脚注、EPUB 文本 / 二进制编辑回读、重命名 / 删除、多书独立保存，以及原有加解密 / 重构 / 图片转换。

刻意改变的安全行为：

1. 书内 JavaScript、表单和主动嵌入不会在阅读 / 预览中运行；依赖脚本的交互型 EPUB 不在“功能不变”保证范围。
2. 生产纯静态部署不能再使用隐式本地账号注册；游客编辑功能不受这项账号策略改变影响。
3. 符号链接型 EPUB 或越界 / Windows 特殊路径会被拒绝。正常资源目录与原文件保存选择不受该内部路径约束替代。
4. Web 出站代理拒绝私网地址、混合公私 DNS 和不安全重定向；桌面原生 AI 调用不是这个服务端代理。

未做真实桌面 WebView、Android / macOS / Linux 界面、安装包安装、真实 AI 付费调用和真实书库操作。直接公网 HTTPS 冒烟因本机解析结果被识别为非公网地址而未完成，未为测试绕过出站安全检查；传输兼容性由隔离 transport 回归覆盖。

## 仍需跟进

- npm 剩余 `cookie 0.6.0` low 公告来自 SvelteKit 的依赖要求；静态部署并关闭 SSR，本次未强行跨兼容范围替换。
- Rust 仍有 quick-xml、quinn-proto、rand、anyhow、crossbeam、event-listener、serde_with 等候选公告，以及部分跨平台 / 停止维护项。尚未统一跨主版本迁移，也不宣称整个 Cargo.lock 已无公告。
- ZIP bomb、累计解压预算、代理并发 / 用户配额、超大字体 / 图片压力测试尚未完成。
- 书库跨窗口的完整事务、文件移动与索引更新之间的恢复机制尚未实现；原子替换修复不等于完整事务修复。Node JSON 数据库只支持当前单进程服务，不应让多个实例共享写同一文件。
- lint 不再工具崩溃，但显现出约 392 个存量规则错误和 18 个警告；没有通过关闭全部规则或批量修改无关业务来制造全绿结果。未修改文件中的存量格式差异也未全量重排。
- 修复前已运行的旧进程、旧安装包、旧部署不会自动获得这些修复，需要重建 / 重启 / 部署新产物。

证据日志位于 `.codex-logs/security-*.log`，依赖结果位于 `.codex-logs/security-audit-after.json` 和 `.codex-logs/security-rust-osv-after.json`。测试始终使用独立数据目录，没有使用真实账号或书库。
