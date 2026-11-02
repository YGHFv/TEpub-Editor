# 项目梳理与安全测试报告

审查日期：2026-10-23（Asia/Shanghai）

审查版本：`1.4.0`，提交 `ea34b33cf9db26dac51e6643bc70b307000b7865`。

## 结论与优先级

项目能够通过现有单元测试、类型检查和两种前端构建，但存在重大安全风险与数据一致性缺陷。**不能把“现有测试全部通过”视为“没有重大问题或漏洞”。**

建议暂缓公开暴露内置 Node 服务，并在处理来源不可信的 EPUB 前优先修复预览隔离、文件路径约束和依赖安全问题。本次没有修改业务代码、升级依赖或操作真实书库与账号。

| 优先级 | 问题 | 证据与验证边界 |
| --- | --- | --- |
| P1 / 高 | EPUB 预览保留不可信脚本，允许同源脚本；桌面预览给书内脚本添加应用 CSP nonce | 运行实际预览函数，确认输出保留脚本并添加可信 nonce；未进行真实浏览器执行或 Tauri IPC 攻击 |
| P1 / 高 | EPUB 文件命令缺少路径边界校验，可越界读取、覆盖与删除 | 提取原函数体，用隔离目录和测试缓存运行；成功读取、覆盖、删除解压目录外的测试文件 |
| P1 / 高 | Web 服务可被单个未登录目录请求打崩 | 运行原始服务，访问测试静态目录 `/_app`，进程因未处理的 `EISDIR` 退出，退出码 1 |
| P1 / 高 | Web 内网访问限制可被 IPv4-mapped IPv6 绕过 | 原始服务将普通回环地址拒绝为 400，却对映射地址返回 200，读取到仅监听回环地址的测试图片 |
| P1 / 高 | Web 数据库整文件快照覆盖会丢失账号，甚至恢复已注销令牌 | 两次注册均返回 200，最终只剩一个账号；注销后令牌先返回 401，再被较早的设置请求恢复为 200 |
| P1 / 待逐项评估 | 锁定依赖命中已公开安全公告，包括 Tauri 和 ZIP 解压依赖 | npm 审计、OSV 版本匹配和上游公告核实；不等同于每条公告在本项目都可利用 |
| P2 / 中 | EPUB 批量写入后回读旧文本，二进制保存后批量读取返回空内容 | 原函数体隔离运行：磁盘已更新，但读取结果分别为原始文本、0 字节 |
| P2 / 中 | 书库所谓原子保存先删除旧索引，存在故障数据丢失窗口 | 代码确认；未对真实书库做断电、磁盘故障或并发写入实验 |

P1 表示建议发布或对外部署前处理；P2 表示应尽快处理的数据可靠性或质量问题。这不是 CVSS 评分。

## 1. 当前项目结构

- 前端：Svelte 5、SvelteKit、TypeScript、Vite，使用静态适配器，`src/routes/+layout.ts` 明确关闭 SSR。
- 桌面 / 移动后端：Tauri 2 与 Rust。`src-tauri/src/lib.rs` 负责应用初始化和命令注册；逻辑已按 EPUB、书库、字体、AI、工具箱等领域拆分。
- 平台抽象：`src/lib/platform/` 统一桌面调用与浏览器降级，但原生文件能力和浏览器文件工作流仍是不同的执行路径。
- 核心业务：TXT 编辑、EPUB 制作、内部文件编辑、阅读、书库、历史版本、字体与图片处理、批量处理、AI 校对和生图。
- Web 服务：`server/web-server.mjs` 提供静态资源、注册登录、设置同步、AI 和远程图片代理；账号数据库为整文件 `users.json`。图书主要保存在浏览器 IndexedDB。
- 构建发布：GitHub Actions 覆盖前端检查、测试、构建与发行版 Rust 测试；当前未发现安全审计或 Node 服务安全回归测试门禁。

主要信任边界是：**导入的 EPUB 内容 → 应用页面 → Tauri 原生文件命令**，以及 **Web 用户输入的 URL → 服务端网络访问**。本次高风险问题集中在这些边界，而非单纯界面布局。

## 2. 实际执行的检查

环境：Windows，Node.js `v24.12.0`、pnpm `10.28.0`、Rust / Cargo `1.92.0`。Cargo 不在初始 PATH，本次只为命令进程补充用户目录下的工具链路径。

| 检查 | 结果 |
| --- | --- |
| `pnpm test` | 27 个测试文件、260 个测试全部通过 |
| `pnpm check` | 0 errors、0 warnings |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked` | Rust 17 个测试全部通过 |
| `pnpm build:web` | 通过 |
| `pnpm build` | 通过 |
| `cargo check --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --locked` | 通过，验证生产资源嵌入路径 |
| `pnpm test:coverage` | 通过；语句 46.83%、分支 39.53%、函数 48.63%、行 48.47% |
| `pnpm lint` | 失败：ESLint 的 `@typescript-eslint/no-unused-vars` 规则在 `src/routes/toolbox/epub-editor/+page.svelte` 崩溃 |
| `pnpm audit --json` | 非零退出；67 条公告，26 high、34 moderate、7 low、0 critical |
| Rust OSV 版本查询 | 查询 Cargo.lock 中 596 个 registry 包记录；29 个包版本命中候选公告，见第 8 节 |

覆盖率仅配置为 `src/lib/**/*.ts`，**不覆盖 Svelte 页面 / 组件、Node 服务、Rust 后端**，因此上述百分比不能作为整项目覆盖率。`webTextHistory.ts` 为 0%、`webAiText.ts` 为 0%，平台适配和部分 EPUB 工具覆盖率也偏低。

构建存在 `webAccount.ts` 同时静态与动态导入的分包提示，不是构建失败，也不是本次重大问题的根因。

## 3. EPUB 预览的脚本信任问题

位置：

- `src/lib/epubEditor/PreviewPane.svelte:310`
- `src/routes/toolbox/epub-editor/+page.svelte:1819`
- `src/routes/toolbox/epub-editor/+page.svelte:3183`
- `src/routes/epub-editor/+page.svelte:1903`
- `src/routes/epub-editor/+page.svelte:2219`

桌面和 Web 预览 iframe 均使用 `sandbox="allow-same-origin allow-scripts"`。输入来自 EPUB XHTML；预览处理没有删除书内脚本或事件属性。桌面 `applyPreviewCspNonce()` 还遍历所有 `style, script`，给来源不可信的书内脚本附加应用当前 nonce。

本次从桌面页面提取并运行实际 `processHtmlForPreview()` 及其辅助函数，使用 happy-dom 做解析与序列化，确认：

```text
untrustedScriptPreserved: true
untrustedScriptNonce: audit-trusted-nonce
```

这是输出层面的验证，不是真实浏览器中的完整利用复现。同源脚本一旦执行，就存在访问父页面、应用存储及桌面桥接能力的风险；具体 Tauri 调用仍取决于运行时和权限判断。不能据此声称已验证远程代码执行。

阅读器还有独立风险：`src/routes/reader/+page.svelte:754` 仅删除 `<script>`，随后在 `src/routes/reader/+page.svelte:3355` 使用 `{@html}` 插入内容。事件属性和 `javascript:` 链接仍会保留。本次 DOM 检查确认 `onerror` 和 `javascript:` 未被去除；是否实际执行还取决于运行时 CSP，尚未实机验证。

修复方向：

- 不给导入内容附加可信脚本 nonce；可信预览辅助代码与书内内容必须分开处理。
- 优先将脚本逻辑移到父级，禁用书内脚本；若确需脚本，使用独立不可信源或不含 `allow-same-origin` 的沙箱，通过严格校验的消息通信。
- 使用可靠的 HTML 清洗策略，覆盖事件属性、危险 URL、嵌套 iframe / object / SVG 等，而不是只删除 script 标签。
- 同时修复桌面预览、Web 预览和阅读器，避免只补其中一个入口。

## 4. EPUB 原生文件命令可越界

位置：

- `src-tauri/src/epub.rs:2088`、`src-tauri/src/epub.rs:2117`：文本 / 二进制读取。
- `src-tauri/src/epub.rs:2277`、`src-tauri/src/epub.rs:2317`、`src-tauri/src/epub.rs:2360`：文本 / 二进制 / 批量写入。
- `src-tauri/src/epub.rs:2512`、`src-tauri/src/epub.rs:2543`、`src-tauri/src/epub.rs:2577`：新增、删除、重命名。
- `src-tauri/src/font.rs:369`：字体删除也直接拼接输入文件名。

这些命令直接执行 `temp_path.join(file_path)`，没有拒绝绝对路径、父目录穿越、Windows 特殊路径或校验最终目标。它们通过 Rust 原生文件系统访问，不能靠前端 fs 插件的 APPDATA scope 自动约束。

本次保持原函数体不变，仅模拟缓存、临时目录及阻塞任务调度，用测试目录中的哨兵文件验证：

```text
TRAVERSAL_READ=AUDIT_SENTINEL
TRAVERSAL_WRITE=AUDIT_OVERWRITE
ABSOLUTE_PATH_DELETE=true
```

风险前提是调用者能触达这些应用命令；它不是独立的公网 HTTP 接口。与预览脚本问题结合时，后果可能扩大到用户权限下的本地文件访问。

修复方向：统一实现路径解析器，禁止绝对路径 / 盘符 / UNC / ADS / 父目录越界；读取、创建、删除和重命名分别校验现有目标及父目录；检查符号链接，确认最终访问仍在允许目录内。增加各入口回归测试，而非只对前端输入框做过滤。

## 5. Web 服务单请求拒绝服务

位置：`server/web-server.mjs:934`、`server/web-server.mjs:975`。

静态处理只检查路径存在，没有确认是普通文件；`createReadStream(file).pipe(res)` 没有错误处理。异步流错误不会被外层同步 try/catch 捕获。

本次运行原始服务，用独立静态根目录建立 `_app` 文件夹，未登录访问 `/_app`，结果：

```text
Error: EISDIR: illegal operation on a directory, read
Unhandled 'error' event
exitCode: 1
```

生产构建通常也包含 `_app` 目录，因此这不是依赖攻击者上传文件才能触发的风险。前置代理若过滤该请求，可以降低暴露面，但不能修复服务本身。

修复方向：用文件类型检查处理目录 / 缺失资源；监听流错误并返回适当 HTTP 状态，保证客户端断开和读取失败不导致进程退出。

## 6. Web SSRF 限制绕过

位置：`server/web-server.mjs:649`、`server/web-server.mjs:658`、`server/web-server.mjs:662`。

IPv4-mapped IPv6 检查只匹配点分十进制尾部，但标准 URL 解析会把地址规范化为十六进制形式。`::ffff:127.0.0.1` 被解析为 `::ffff:7f00:1` 后不再命中拦截。

本次创建只监听回环地址的测试图片服务，并用测试账号调用原始图片代理：

```text
普通回环 URL: 400
映射 IPv6 URL: 200
loopbackServerHits: 1
privateImageReturned: true
```

代理要求登录，但开放注册使“需要账号”不能代替内网边界防护。本次只验证图片返回，并未验证读取任意格式响应。

还发现两项尚未做真实网络复现的风险：

- `validatePublicHttpUrl()` 做 DNS 查询后，`fetch()` 会自行连接，没有绑定已检查的解析结果，存在 DNS 重绑定 / 校验与使用分离风险。
- AI 校对与生图请求默认自动跟随重定向；只验证初始 URL，未像远程图片路径一样逐跳校验。

修复方向：正确分类 IPv4、IPv6 和映射地址；校验所有解析结果并约束实际连接目标；禁止未检查的自动重定向；加入回环、私网、链路本地、映射地址和 DNS / 重定向测试。

## 7. Web 数据库并发覆盖与令牌复活

位置：`server/web-server.mjs:46`、`server/web-server.mjs:54`、`server/web-server.mjs:851`。

每个请求先载入整份数据库，再等待请求体，最后写回整份快照。等待期间其他请求可以修改数据库，较早请求完成后会把新状态覆盖。

实验一：延迟完成注册 A 的请求体，在此期间完成注册 B，再完成 A：

```text
两次注册状态: 200, 200
最终账号: audit_alpha
audit_beta 丢失: true
```

实验二：启动较早的设置 PUT，但延迟请求体结束；此期间注销，再结束 PUT：

```text
注销状态: 200
注销后旧令牌: 401
较早的设置 PUT: 200
PUT 完成后旧令牌: 200
revokedTokenResurrected: true
```

因此后果不只是“偶尔丢设置”，还包括会话撤销失效。设置同步本身是正常业务路径，也可能自然产生这种交错。

`loadDb()` 对所有读取 / 解析失败都返回空库，`saveDb()` 直接覆写真实文件，还存在损坏库被当空库覆盖和写入故障风险，本次未注入磁盘故障。

修复方向：优先改用有事务的存储；若保留 JSON，至少将修改组织为串行事务，在事务内重读、重新鉴权、更新、原子替换，不能写回过期快照。数据库损坏应显式报错，不应静默回退为空库。

## 8. 依赖安全公告

前端锁定依赖的审计结果为 67 条公告，涉及 15 个包名。其中包含开发服务器、构建工具、SSR 功能和运行时解析器，不能统一解释为“线上存在 67 个可利用漏洞”。

值得优先评估的锁定版本：

- Vite `6.4.1`：命中开发服务器文件访问等公告；重点避免向不可信网络暴露开发服务。
- Svelte `5.46.4`、SvelteKit `2.49.5`：存在多项公告，但本项目静态部署并关闭 SSR，部分 SSR / remote-form 公告并非当前生产入口。
- `@xmldom/xmldom 0.8.13`：经 fonteditor-core 引入，存在解析复杂度和 XML 序列化类公告；需要结合实际字体处理路径评估。

Rust 查询不是 cargo-audit：本机未安装该工具，本次使用 OSV API 对 Cargo.lock 的 registry 包版本做匹配。42 个公告 ID 按别名归并为 35 组，其中 11 组仅为停止维护提示；29 个包版本命中。Cargo.lock 包含跨平台及未启用依赖，不能据此宣称它们全部进入当前 Windows 产物。

优先项：

- **Tauri `2.9.5`** 命中 `GHSA-7gmj-67g7-phm9`：Windows / Android 下远程页面可能被误判为本地来源。上游给出的修复版本为 `2.11.1`。本次检查安装源码，确认仍存在仅检查首个域名标签的实现；未完成恶意远程导航到 IPC 的实机复现。
- **zip `8.6.0`** 命中 `RUSTSEC-2026-0367/0368/0369`。本项目 `src-tauri/src/epub.rs:1778` 确实调用 `ZipArchive::extract()`。尤其需要评估提取符号链接指向目录外的风险；Unix 权限位问题需区分普通用户与特权进程，不能泛化成 Windows 已验证提权。上游公告给出的修复版本为 `9.0.0`。
- **TLS 依赖**：rustls `0.23.40`、rustls-webpki `0.103.13`、webpki-roots `1.0.7` 均命中候选公告，需在兼容性测试后更新。
- quick-xml 在锁文件中的版本命中复杂度 / 内存类公告，但本次搜索项目 Rust 源码未发现直接调用，不能据此判定当前 EPUB 导入可触发该特定公告。
- quinn-proto 命中多条公告，但当前 Windows 默认特性依赖树未输出使用者；它不是已确认的当前默认网络攻击面。

来源与原始响应保存在 `.codex-logs/audit-2026-10-23-dependencies.json`、`.codex-logs/audit-2026-10-23-rust-osv.json`、`.codex-logs/audit-2026-10-23-rust-advisories-all.json`。

本次核实的上游来源包括：

```text
https://github.com/tauri-apps/tauri/security/advisories/GHSA-7gmj-67g7-phm9
https://rustsec.org/advisories/RUSTSEC-2026-0367.html
https://rustsec.org/advisories/RUSTSEC-2026-0368.html
https://rustsec.org/advisories/RUSTSEC-2026-0369.html
https://github.com/vitejs/vite/security/advisories/GHSA-p9ff-h696-f583
https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe
https://api.osv.dev/v1/querybatch
```

应受控升级并重新运行测试、两种前端构建、生产 Tauri 检查和关键业务回归，不建议无差别执行强制修复。

## 9. EPUB 缓存一致性缺陷

位置：

- `src-tauri/src/epub.rs:2327`：二进制保存将 `Default::default()`，即空 Vec，写入二进制缓存。
- `src-tauri/src/epub.rs:2377`：批量写入删除缓存项。
- `src-tauri/src/epub.rs:2158`、`src-tauri/src/epub.rs:2221`：缓存未命中时从原始 EPUB ZIP 读取，而不是已编辑的解压目录。

用实际函数体和真实 ZIP 依赖隔离验证：

```text
BINARY_DISK=NEW_BINARY
BINARY_BATCH_LENGTH=0
TEXT_DISK=NEW_TEXT
TEXT_BATCH=ORIGINAL_TEXT
```

批量文本 / OPF 写入和其他命令之间会出现“磁盘新、回读旧”的不一致，可能影响预览和后续修改。二进制保存命令目前未在前端搜索到直接调用，因此其当前用户可达范围低于批量写入缺陷，但命令已注册且行为错误。

修复方向：明确解压目录是编辑会话的权威来源；所有读取优先使用编辑数据；二进制缓存写入真实内容或正确失效；对新增、删除、重命名同步处理缓存。增加“批量写入后回读”“二进制替换后预览”“未整体保存时跨命令读取”的测试。

## 10. 其他重要风险与测试缺口

- `src-tauri/src/library.rs:1190` 的“原子保存”先删除旧 `library.json` 再 rename，失败时可能失去原索引。固定 `.tmp` 文件名及无事务的跨窗口读改写也值得测试。应采用保留原文件的原子替换策略，传播同步 / 指针写入错误，并在修改文件与索引之间设计恢复机制。
- `src/lib/webAccount.ts:154` 在 API 失败的本地账号降级路径中把密码明文写入 localStorage。静态部署 / API 返回非 JSON 或网络故障可能进入该路径。建议禁用生产环境的隐式本地账号降级，至少明确它不是服务端账号，且不要存储明文密码。
- `server/web-server.mjs:427`、`server/web-server.mjs:478` 先完整 `arrayBuffer()`，再检查 64 MB 限制；校对接口 `response.text()` 没有大小限制。限制发生在分配之后，不能防止峰值内存耗尽。请求侧允许 128 MB 且无代理并发配额，也应治理。本次未运行耗尽内存压力测试。
- EPUB 导入 / 解压路径未发现统一的条目数、单条目解压量、累计解压量或压缩比预算。应针对 ZIP bomb、损坏 ZIP、超大图片、异常字体和病态 XML 增加资源限制与恶意样本测试，本次未执行会占满磁盘 / 内存的攻击样本。
- `pnpm lint` 规则崩溃，当前无法把 lint 作为有效质量门；应修复工具组合 / 配置后重新建立基线。
- 现有测试主要覆盖纯逻辑；安全边界、账号并发、原生文件约束、文件系统故障和端到端业务缺少对应回归。CI 不会因为本次复现出的这些缺陷而失败。

## 11. 建议修复顺序

1. 隔离不可信 EPUB 预览，取消书内脚本 nonce 授权；统一补全原生文件路径与符号链接约束。
2. 修复 Web 静态流错误、映射 IPv6 / DNS / 重定向检查、账号数据库事务及会话撤销。
3. 优先更新 Tauri、ZIP、TLS 和其他有实际攻击面依赖，逐项复核公告与兼容性。
4. 修复 EPUB 编辑缓存、书库原子保存及故障恢复，补齐跨命令、历史版本和跨窗口测试。
5. 恢复 lint，增加 Node API 集成测试、恶意 EPUB 回归、安全依赖门禁和关键流程端到端测试。

## 12. 证据、范围与未完成项

原始验证结果：

- `.codex-logs/audit-server-ArtNnm/results.json`：注册丢失、图片代理内网绕过、目录请求崩溃。
- `.codex-logs/audit-logout-DdYpTp/results.json`：注销令牌复活。
- `.codex-logs/audit-rust-path-Ff4v2b/results.txt`：路径越界；同目录 `main.rs` 是原函数体测试 harness。
- `.codex-logs/audit-rust-cache-Y67vEE/results.txt`：缓存回读不一致；同目录 `main.rs` 是原函数体测试 harness。
- `.codex-logs/audit-2026-10-23-html-output.json`：不可信脚本保留 / nonce 附加、阅读器危险属性保留。
- `.codex-logs/audit-2026-10-23-coverage.log`、`.codex-logs/audit-2026-10-23-coverage/index.html`：覆盖率。
- `.codex-logs/audit-2026-10-23-build-tauri.log`、`.codex-logs/audit-2026-10-23-cargo-production.log`：构建与生产路径检查。

所有破坏性复现只读写本次创建的测试目录与哨兵文件，测试账号也只存在于独立数据目录。测试服务已停止，生成的覆盖率文件已移到忽略的日志目录；未修改现有源码或锁文件。

未进行完整原生 UI、真实浏览器、Android / macOS / Linux 安装包测试、云端部署渗透、真实 AI 服务请求、磁盘故障 / 断电实验或高负载资源耗尽实验。浏览器控制工具本次不可用，HTML 相关验证停留在实际处理函数的 DOM 输出层面。

因此，本报告能够证明所列本地复现的行为，但不宣称已经完成完整渗透测试，也不保证没有其他漏洞。
