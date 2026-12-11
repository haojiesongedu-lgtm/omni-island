# OmniIsland v0.1

OmniIsland 是面向 macOS 刘海屏和无刘海显示器的桌面工具，采用 Tauri v2、Rust、TypeScript strict、React 和 Vite。界面遵循 [v2 原型](design/ui-prototype.html)，提供媒体、文件架、剪贴板历史和专注计时。

## 本地启动

使用 Node.js 22.12 或更新的受支持版本、当前 stable Rust 和 Tauri 系统依赖。macOS 需要 Xcode Command Line Tools。

```sh
npm ci
npm run tauri -- dev
npm run typecheck
npm test
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --bundles app
```

本地 release 应用包位于 `src-tauri/target/release/bundle/macos/OmniIsland.app`。为包内二进制设置 `OMNIISLAND_TRACE=1` 可查看窗口状态、系统 HUD 变化和拖放事件数量。

## 交互

- 默认悬停 150 毫秒展开，移出后等待 260 毫秒收起。设置中可改为点击展开，点外部或按 Esc 收起。F10 打开设置，⌘M／Ctrl+M 最小化。
- 默认 ⌘⇧Space 切换面板，可改为 ⌥⇧Space 或关闭。主动呼出聚焦，收起时如果仍在前台则归还给原前台应用。悬停展开和全屏避让后的恢复保持当前焦点。
- 默认避让当前显示器上的全屏窗口。显式呼出优先于避让。最大化指示条可选，运行中的计时胶囊优先显示。开启穿透后，收起窗口的鼠标命中交给下方应用。快捷键、托盘展开或再次启动可呼出可交互面板。
- **主页**。连接本机媒体会话以播放、暂停和切歌。真实封面可用时用于进度条和波形取色。波形动画反映播放状态。右区显示运行中或暂停中的真实计时，平时留白。
- **文件架**。文件拖入可交互的顶部区域时展开，拖离恢复先前界面，完成拖放只保存路径。也可通过选择器暂存。点击文件卡复制绝对路径，关闭图标仅移除记录。
- **剪贴板**。默认暂停。启用后记录新复制的纯文本，最多 24 条，每条至多 16 KiB，退出时清空。可暂停、清空或点击条目复制。
- **计时**。25 分钟倒计时使用绝对截止时间。活动胶囊可查看进度、暂停、继续和结束。
- **系统 HUD**。CoreAudio 读取默认输出设备和音量。亮度与键盘背光使用运行时探测的只读 getter。应用观察系统变更，系统控件继续处理原操作。

## 平台实现

| 平台 | 窗口与输入 | 媒体 |
| --- | --- | --- |
| macOS 12+ | AppKit 贴顶、置顶和透明输入处理，跟随当前显示器并读取刘海宽度。 | Apple Music / Spotify Apple Events，Apple Music 本地封面。 |
| Windows | 保留 Win32 悬浮、DPI 感知窗口区域、托盘和 Tauri 单实例插件。 | 保留 SMTC 和缩略图。 |
| Linux X11 | 保留 GDK 后端检测、GTK input shape、悬浮定位与单实例。 | 保留 MPRIS 和本地封面。 |
| Linux Wayland | 探测 GTK 3 layer-shell 及实际协议版本。满足条件时使用浮层，否则使用普通窗口和窗口级操作。 | 保留 MPRIS 和本地封面。 |

macOS 单实例使用文件锁和用户私有 Unix 套接字。Linux 使用检查对端 UID 的抽象 Unix 套接字。Windows/Linux 的前台窗口探测和焦点归还留待对应平台验证。

## 插件接口

在 [卡片接口](src/cards/types.ts) 声明 `CardPlugin<Context>`，并通过 [应用注册表](src/App.tsx) 的 `defineCards` 注册。每张卡提供唯一 ID、可访问名称、图标和渲染函数。渲染函数收到上下文与当前可见状态，桌面能力由 Rust 命令提供。AI 图标为预留入口。

命令结果、截图和待复核项见 [验证记录](verification/REPORT.md)。
