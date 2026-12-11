# OmniIsland v0.1 验证记录

项目根目录为 `/Users/Achilles/Documents/wdnmd/omni-island`，Git 独立初始化于该目录。产品方提供的 [v2 原型](../design/ui-prototype.html) 最新 SHA-256 为 `4f35ed3b0d1be1458e53bd44193441f3f6b40b618ff188fd14f9569f3fae6e4e`。

## 文件清单

| 路径 | 内容 |
| --- | --- |
| `src/App.tsx`、`src/style.css`、`src/icons.tsx` | v2 形变、矢量图标、导航和窗口状态 |
| `src/cards/`、`src/interaction.ts`、`src/timer.ts`、`src/shelf.ts`、`src/artwork.ts` | 四卡、设置、插件注册、计时、暂存、封面取色 |
| `src/core.test.ts` | 前端回归测试 |
| `src-tauri/src/interaction.rs`、`src-tauri/src/platform/` | 窗口策略、快捷键、单实例、系统 HUD 和平台适配 |
| `src-tauri/src/main.rs`、`clipboard.rs`、`media.rs` | Tauri 命令、托盘、剪贴板及媒体 |
| `src-tauri/tauri.conf.json`、`Info.plist`、`capabilities/`、`icons/` | 应用包配置、授权说明和图标 |
| `package*.json`、`src-tauri/Cargo.*`、`tsconfig.json`、`vite.config.ts`、`index.html` | 构建和依赖锁定 |
| `design/ui-prototype.html`、`verification/` | 原型原件和验收证据 |

## 命令与结果

本机为 Apple M5、arm64、macOS 27.2.1（26B131）。内建显示屏为 1470×956 逻辑点、2× 缩放、安全区高 32 点。使用 Node.js 22.22.0、npm 10.9.4 和 Rust 1.100.1。

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 8 项通过 |
| `cargo check --manifest-path src-tauri/Cargo.toml` | macOS 通过 |
| `cargo test --manifest-path src-tauri/Cargo.toml` | 5 项通过 |
| `npm run tauri -- build --bundles app` | arm64 release 应用包构建通过 |
| `codesign --force --sign - <OmniIsland.app>` 和 `codesign --verify --strict <OmniIsland.app>` | 本地临时签名和检查通过 |
| 执行 release 包内 `Contents/MacOS/omni-island` | 启动成功 |

旧一轮 Windows/Linux 目标使用本地资源或 pkg-config 替身进行 Rust 类型检查。最终范围聚焦 macOS，本轮未重新验收这两端的构建、链接或桌面运行。

## macOS 实测

- 观察了 268×36 贴顶胶囊、644×204 主页、316×38 活动计时、296×40 HUD 和最大化指示条。媒体处于无会话，右区可切换为真实专注计时。
- 原生选择器暂存原型路径，移除记录后确认原型哈希。未点击复制路径。保持剪贴板暂停，测试期间未访问或改写通用剪贴板。
- 胶囊暂停与继续保持剩余时间，结束恢复普通胶囊。设置从悬停改为点击并在重启后保留，Esc 正常收起。悬停定时与取消由假时钟回归测试覆盖。
- 使用独立 AppKit 见证窗口验证主动展开成为前台，Esc 后见证应用恢复前台。见证窗口在物理屏幕进入系统全屏 Space 后日志记录隐藏，离开全屏后记录恢复，最大化时显示指示条。
- 实际调整 CoreAudio 内建扬声器音量、内建屏亮度和键盘背光。采集三个系统 HUD 后恢复原值。
- 全局快捷键已成功注册。GUI 工具定向投递的按键和跨应用拖动未产生可确认的系统级快捷键及拖放回调。实体外部点击、端到端快捷键与穿透、拖入或取消、托盘操作仍待物理输入复核。

## 证据

- [原生坐标与前台状态](macos-window-geometry.txt) · [窗口与硬件 HUD 日志](macos-native-trace.log)
- [展开主页](macos-expanded-home.jpg) · [macOS 贴顶](macos-top-docked.jpg) · [设置](macos-settings.jpg) · [最大化指示条](macos-maximized-indicator.jpg)
- [活动计时胶囊](macos-timer-live.jpg) · [展开计时](macos-timer-expanded.jpg) · [主页右区计时](macos-home-active-timer.jpg)
- [系统音量](macos-system-volume-hud.jpg) · [屏幕亮度](macos-system-brightness-hud.jpg) · [键盘背光](macos-system-keyboard-hud.jpg)
- [文件架](macos-file-shelf.jpg) · [暂停的剪贴板](macos-clipboard-paused.jpg)

截图工具将应用窗口的透明背景合成为白色。Rust 单测覆盖圆角透明区、全屏与最大化几何，以及无刘海显示器的边界。外接显示器切换、其它输出设备、真实媒体播放控制和封面仍待实机复核。
