# OmniIsland

跨平台流体灵动岛桌面工具（基于 **Tauri v2 + Rust + TypeScript + React** 构建），支持 **macOS / Windows / Linux**。

## 核心功能（v0.3.0）

- **纯黑 / 纯白双纯色主题 + 跟随系统**：支持深色纯黑、浅色纯白两套极简高对比主题，macOS 顶部反向凹圆角随主题无缝切换。
- **BrimDeck 触发与触控板/滑轮翻页**：默认悬停 150ms 展开 / 移出 260ms 自动收起；展开状态下支持鼠标滚轮与触控板双指上下滑动翻页。
- **媒体控制 & 封面取色**：支持 macOS Apple Music / Spotify、Windows SMTC、Linux MPRIS2，专辑封面主色驱动动态波形与进度条。
- **完整双栏天气 & 多城市管理**：支持添加/切换多座关注城市或自动定位，展示体感、湿度、风向、AQI、24h 温度曲线、降水概率及多日预报。
- **全平台日历日程（含月历表）**：左侧完整月历网格 + 右侧当日日程时间线，支持增删改；macOS 双向同步系统「日历」，Windows / Linux 本地持久化存储。
- **Agent 用量监控**：自动扫描本机 Codex CLI（含实时 5h/周配额进度与 Token）、Claude Code、Gemini / Antigravity 与 Qoder CLI 的会话活跃度。
- **文件中转架 & 剪贴板历史**：支持拖放暂存常用文件、按需记录剪贴板历史并一键恢复。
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
