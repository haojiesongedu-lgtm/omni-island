# 开发、验收与发布

[用户指南](../README.md) · [持续集成](../.github/workflows/ci.yml) · [发布工作流](../.github/workflows/release.yml)

## 准备与运行

项目使用 Tauri 2、Rust stable、React 和 TypeScript。准备 Node.js 22、npm 及目标系统的原生构建环境。macOS 使用 Xcode 工具链和 macOS 14+ SDK，Windows 使用 MSVC C++ 构建工具及 WebView2，Ubuntu 22.04 的 WebKitGTK、AppIndicator 等依赖见 CI 的 Install Linux system libraries 步骤。

```sh
npm ci
node scripts/check-docs.mjs
npm run typecheck
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- dev
```

单独运行 `npm run dev` 仅预览前端。原生权限、窗口、托盘和快捷键需在桌面应用中验证。[v0.1 验证记录](../verification/REPORT.md) 仅作历史参考。

## 每版验收

按系统、架构和桌面会话记录版本、步骤、结果及未测项。使用测试账户和非敏感数据。构建成功不能证明实机行为。

- 对照 README 检查四个目标的安装和退出入口。验证悬停、点击、单次滚动翻页、Esc、快捷键及穿透恢复。检查主题和语言双窗口同步、卡片排序重启保留。
- Mac 验证全屏避让、⌘Q 驻留和菜单退出。Windows、Linux 检查自启动开关和本地日程增删改及重启保留。Linux 分别检查 X11、Wayland Layer Shell、普通窗口回退和无托盘场景。
- 分别测试无播放器、播放、暂停、缺封面及不支持切歌。用临时文件验证复制路径和移除后原件保留。用无敏感内容的文本验证剪贴板启动基准、暂停、恢复、清空及退出重启。
- 使用隔离的测试记录核对 Agent 的零值、缺失、重置过期、跨账户和跨日数据。仅检测安装的工具不能产生虚构用量。
- 在测试环境核对更新检查失败、跳过同一版本、确认下载、签名校验及重启。反馈时仅附必要的脱敏信息。

## 维护发布说明

1. 每版先看上一标签到待发布提交的差异，例如 `git diff v0.3.1 v0.3.2`。同步更新 README 的入口、实际能力和限制。不要把未合并的功能或未测平台写成已交付。
2. 在打标签前提交 `docs/releases/<完整标签>.md`，例如 [v0.3.2](releases/v0.3.2.md)。文件全文就是 Release 正文。按用户可见的新增、修复、升级注意事项分组，没有变化的类别可明确写无。说明行为或权限默认值变化、迁移步骤、安装包差异和已知限制，附完整 GitHub 比较链接。不要放内部日志、密钥或仅仓库内可用的相对链接。
3. 在仓库根目录运行 `node scripts/release-notes.mjs v0.3.2`（替换成目标标签）预览，再运行 `node scripts/check-docs.mjs`。检查版本、文件名、安装包名称和 README 最新版本入口。发布脚本按标签精确读取，文件缺失、空白或不可读会在构建和发布前报错。修正记录后再走发布流程。
4. 推送版本标签会触发发布。手工选择分支时仅构建，不读版本记录，不创建 Release。手工选择标签仍按该标签发布。四个目标共享同一正文，保持 updater 公钥、签名密钥配置及更新清单生成逻辑一致。
5. 发布后用 `gh release view v0.3.2`（替换标签）复核正文、两种 Mac DMG、Windows NSIS、Linux AppImage、更新包、签名和 `latest.json`。历史正文如经人工修订，应同步回对应文件。更新仓库文件本身不会修改已上线的 Release。

## macOS 日历权限与签名

- 从「日历日程」或「设置 → 天气与日历」点击「授权完整访问」。macOS 14 起，EventKit 区分完整访问与仅添加日程。macOS 12–13 使用旧版授权 API。构建需要 macOS 14 或更新的 SDK 来识别两种访问级别，运行要求仍为 macOS 12 起。启动、窗口重新获得焦点和定期刷新只检查权限及可读数据。拒绝、受限或仅添加时，可从应用打开「系统设置 → 隐私与安全性 → 日历」，检查权限后返回应用。
- 原生桥在同一个串行队列中读写，并在授权变化后重建 EventKit store。两窗口同时请求时共享同一个系统请求。月历使用本地时间的可见网格起止，包含相邻月份的可见日期。旧偏好 `calendarDays` 自动忽略。Windows 与 Linux 继续使用 `calendar_events.json`。
- `src-tauri/Info.plist` 提供新旧日历用途说明。开发构建由 Tauri 嵌入 plist，打包后可查看 `OmniIsland.app/Contents/Info.plist`。当前发布配置未启用 App Sandbox。若以后启用，需为沙盒构建添加 `com.apple.security.personal-information.calendars` entitlement。 [Apple EventKit 授权迁移](https://developer.apple.com/documentation/technotes/tn3153-adopting-api-changes-for-eventkit-in-ios-macos-and-watchos) · [Apple App Sandbox 日历说明](https://developer.apple.com/documentation/eventkit/accessing-the-event-store)
- 开发二进制、临时签名（ad hoc）包与 Developer ID 发布包的指定要求可能不同，因此 TCC 可能要求重新授权。应在固定路径使用相同 bundle ID（`com.omniisland.desktop`）及一致的 Developer ID Application 身份验证跨构建行为。默认构建会对整个 .app 使用临时签名。发布时可用 `APPLE_SIGNING_IDENTITY` 指定已配置的 Developer ID 身份。发布工作流中的 `TAURI_SIGNING_PRIVATE_KEY` 用于签署更新制品。 [Tauri macOS 签名](https://v2.tauri.app/distribute/sign/macos/) · [Apple 指定要求](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)

## 日历与多城市回归

1. 在授权测试用户中打开打包版。检查启动和焦点切换无系统授权弹窗。由测试人员点击授权并选择权限。验证仅添加、拒绝、完整访问和外部更改后的复查。限制状态可在已有受管理的环境中验证。
2. 分别在本机日历和已配置同步账户的一次性测试日历放入跨月、午夜和全天测试项。在月历前后翻页，比较对应日期的条数。仅记录权限及计数。设置 `OMNIISLAND_TRACE=1` 可让应用在终端输出权限状态、日历数及查询返回的日程数。
3. 两窗口分别搜索「北京」和「Tokyo」，选择候选项，切换并删除当前城市。检查删除后回退到首个保存城市，无保存城市时回退到自动定位。再次选同一候选项应去重。切换窗口和重启后比较两处城市列表及选中状态。可用 `cargo test --manifest-path src-tauri/Cargo.toml public_cities_resolve_and_load_forecasts -- --ignored` 验证公开城市的搜索与预报。
4. 在岛内打开城市管理，测试输入、候选按钮、滚轮、移出悬停区、切到其他应用再回岛、Esc 及返回按钮。面板期间保留编辑状态，关闭后恢复原收起方式。可在断网后测试搜索失败和重试，再搜索无匹配的字符串。
