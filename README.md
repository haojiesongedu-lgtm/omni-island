# OmniIsland

跨平台流体灵动岛桌面工具（基于 **Tauri v2 + Rust + TypeScript + React** 构建），支持 **macOS / Windows / Linux**。

## 核心功能（v0.3.1）

- **纯黑 / 纯白双纯色主题 + 跟随系统**：支持深色纯黑、浅色纯白两套极简高对比主题，macOS 顶部反向凹圆角随主题无缝切换。
- **BrimDeck 触发与触控板/滑轮翻页**：默认悬停 150ms 展开 / 移出 260ms 自动收起；展开状态下支持鼠标滚轮与触控板双指上下滑动翻页。
- **媒体控制 & 封面取色**：支持 macOS Apple Music / Spotify、Windows SMTC、Linux MPRIS2，专辑封面主色驱动动态波形与进度条。
- **完整双栏天气 & 多城市管理**：支持添加/切换多座关注城市或自动定位，展示体感、湿度、风向、AQI、24h 温度曲线、降水概率及多日预报。
- **全平台日历日程（含月历表）**：左侧完整月历网格 + 右侧当日日程时间线，支持增删改；macOS 双向同步系统「日历」，Windows / Linux 本地持久化存储。
- **Agent 用量监控**：自动扫描本机 Codex CLI（含实时 5h/周配额进度与 Token）、Claude Code、Gemini / Antigravity 与 Qoder CLI 的会话活跃度。
- **文件中转架 & 剪贴板历史**：支持拖放暂存常用文件、默认在内存中记录剪贴板文本历史，支持暂停、清空和一键恢复。
- **独立设置与页面编辑窗口**：点击齿轮弹出独立窗口（修复离开灵动岛抢焦点消失问题），可自由编排灵动岛页面、主题、主页伴随区与触发行为。
- **软件内自动更新闭环**：开启「自动检查更新」后，发现新版在展开态与收起态齿轮显示蓝色提示点；点击直接跳转更新确认，选择「是」带进度条下载并自动重启，选择「否」清除提示点并收起齿轮。
- **三端开机启动与驻留逻辑**：macOS 按 `⌘Q` 仅退出程序坞并常驻顶部菜单栏（右键提供「设置…」与「退出」）；Windows / Linux 支持开机自动启动与系统托盘菜单。

## 本地开发与验证

```bash
npm install
npm run typecheck
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- build
```

### macOS 日历权限与签名

- 从「日历日程」或「设置 → 天气与日历」点击「授权完整访问」。macOS 14 起，EventKit 区分完整访问与仅添加日程。macOS 12–13 使用旧版授权 API。构建需要 macOS 14 或更新的 SDK 来识别两种访问级别，运行要求仍为 macOS 12 起。启动、窗口重新获得焦点和定期刷新只检查权限及可读数据。拒绝、受限或仅添加时，可从应用打开「系统设置 → 隐私与安全性 → 日历」，检查权限后返回应用。
- 原生桥在同一个串行队列中读写，并在授权变化后重建 EventKit store。两窗口同时请求时共享同一个系统请求。月历使用本地时间的可见网格起止，包含相邻月份的可见日期。旧偏好 `calendarDays` 自动忽略。Windows 与 Linux 继续使用 `calendar_events.json`。
- `src-tauri/Info.plist` 提供新旧日历用途说明。开发构建由 Tauri 嵌入 plist，打包后可查看 `OmniIsland.app/Contents/Info.plist`。当前发布配置未启用 App Sandbox。若以后启用，需为沙盒构建添加 `com.apple.security.personal-information.calendars` entitlement。 [Apple EventKit 授权迁移](https://developer.apple.com/documentation/technotes/tn3153-adopting-api-changes-for-eventkit-in-ios-macos-and-watchos) · [Apple App Sandbox 日历说明](https://developer.apple.com/documentation/eventkit/accessing-the-event-store)
- 开发二进制、临时签名（ad hoc）包与 Developer ID 发布包的指定要求可能不同，因此 TCC 可能要求重新授权。应在固定路径使用相同 bundle ID（`com.omniisland.desktop`）及一致的 Developer ID Application 身份验证跨构建行为。默认构建会对整个 .app 使用临时签名。发布时可用 `APPLE_SIGNING_IDENTITY` 指定已配置的 Developer ID 身份。发布工作流中的 `TAURI_SIGNING_PRIVATE_KEY` 用于签署更新制品。 [Tauri macOS 签名](https://v2.tauri.app/distribute/sign/macos/) · [Apple 指定要求](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)

### 日历与多城市回归

1. 在授权测试用户中打开打包版。检查启动和焦点切换无系统授权弹窗。由测试人员点击授权并选择权限。验证仅添加、拒绝、完整访问和外部更改后的复查。限制状态可在已有受管理的环境中验证。
2. 分别在本机日历和已配置同步账户的一次性测试日历放入跨月、午夜和全天测试项。在月历前后翻页，比较对应日期的条数。仅记录权限及计数。设置 `OMNIISLAND_TRACE=1` 可让应用在终端输出权限状态、日历数及查询返回的日程数。
3. 两窗口分别搜索「北京」和「Tokyo」，选择候选项，切换并删除当前城市。检查删除后回退到首个保存城市，无保存城市时回退到自动定位。再次选同一候选项应去重。切换窗口和重启后比较两处城市列表及选中状态。可用 `cargo test --manifest-path src-tauri/Cargo.toml public_cities_resolve_and_load_forecasts -- --ignored` 验证公开城市的搜索与预报。
4. 在岛内打开城市管理，测试输入、候选按钮、滚轮、移出悬停区、切到其他应用再回岛、Esc 及返回按钮。面板期间保留编辑状态，关闭后恢复原收起方式。可在断网后测试搜索失败和重试，再搜索无匹配的字符串。
