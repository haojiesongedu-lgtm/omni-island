# OmniIsland

跨平台流体灵动岛桌面工具（基于 **Tauri v2 + Rust + TypeScript + React** 构建），支持 **macOS / Windows / Linux**。

## 核心功能（v0.2.0）

- **纯黑液态灵动岛**：macOS 贴顶反向凹圆角无缝融合；Windows 与 Linux 顶部悬浮胶囊；单形状弹簧形变动效。
- **BrimDeck 触发与避让规则**：默认悬停 150ms 展开 / 移出 260ms 自动收起（支持全局鼠标穿透、点击展开、`Esc` 收起、全屏自动避让与全局快捷键）。
- **媒体控制 & 封面取色**：支持 macOS Apple Music / Spotify、Windows SMTC、Linux MPRIS2，专辑封面主色驱动动态波形与进度条。
- **实时天气**：支持自动定位或自定义城市，展示当前温度、体感、湿度、风速及未来逐三小时预报。
- **macOS 独占双向日历**：直接同步 macOS 系统「日历」日程，支持在岛内新建、修改与删除并即时写回系统日历。
- **Agent 用量监控**：自动扫描本机 Codex CLI、Claude Code、Gemini / Antigravity 与 Qoder CLI 的会话活跃度、Token 与配额进度。
- **文件中转架 & 剪贴板历史**：支持拖放暂存常用文件、按需记录剪贴板历史并一键恢复。
- **独立设置与页面编辑窗口**：点击右上角齿轮弹出独立配置窗口，支持自由开关、排序灵动岛卡片、定制主页右侧伴随区及收起胶囊显示内容。
- **多端生命周期与开机启动**：
  - **macOS**：`⌘Q` 仅退出程序坞（Dock），后台进程、灵动岛与顶部菜单栏图标继续保留；右键菜单栏图标可打开「设置…」或「退出 OmniIsland」。
  - **Windows / Linux**：支持开机自动启动与系统托盘快捷菜单（展开/收起、设置、自启开关、检查更新、退出）。
- **软件内自动更新**：支持从 GitHub Releases 自动检查签名更新、显示下载进度并在软件内一键安装重启。

## 本地开发与验证

```bash
npm install
npm run typecheck
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- build
```
