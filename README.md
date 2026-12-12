# Antigravity Project Sidebar

A lightweight, zero-dependency Sidecar plugin for **Google Antigravity** that brings a **Codex-style project-grouped conversation sidebar**, smart status strips (**Needs Input / Running / Unread**), concise Chinese title localization, and drag-and-drop partitioning — without modifying `app.asar`.

---

## Features / 核心功能

- **Codex-Style Project Grouping / 按项目分类**：自动将左侧对话按所属项目折叠归类，支持直接在项目行右侧点击 `+` **在当前项目内新建对话**（新对话自动归入该项目），未关联项目的对话归入底部「未分组对话」。
- **Top Status Strips / 顶部三状态分组**：自动在项目上方展示 **需要输入 (Needs Input)**、**正在进行 (In Progress)** 与 **未读 (Unread)** 分组；后台对话完成后自动点亮未读蓝点。
- **Concise Title Localization / 对话标题汉化精简**：内置 Google GTX 批量翻译与中文标题精简引擎，自动去除冗余前后缀并将标题控制在舒适阅读宽度（悬停可查看完整译文与原标题），支持本地持久化缓存。
- **Deep Partitioning & Drag-and-Drop / 深度分区与拖拽**：支持自定义分区、5 色分区标签、拖拽项目进出分区、拖拽对话到指定项目、即时搜索过滤与仅看活跃切换。
- **Native Conversation Actions / 原生对话操作**：右键或点击 `...` 支持 **置顶 / 取消置顶**、**自定义短标题**、**归档对话**、**删除对话** 与 **手动归入项目**。
- **Zero Dependencies / 零外部依赖**：纯 Node.js 22+ 原生 `WebSocket` 与 `fetch` 实现，无 `node_modules`，不改动官方 Antigravity 安装包签名。

---

## Installation / 安装使用

### Option 1: One-Click Install Scripts / 各端一键安装脚本

- **macOS / Linux**：解压 Release 包后运行：
  ```bash
  bash install.sh
  ```
- **Windows**：解压 Release 包后直接双击 `install.bat`，或在 PowerShell 中运行：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  ```

### Option 2: Install from Source / 从源码安装

```bash
npm run install:local
```

This copies the plugin into `~/.gemini/config/plugins/antigravity-project-sidebar`. Enable **Project Sidebar** in Antigravity's Plugins manager and restart Antigravity.

> Note: If you also use `Obsidian Prism` with `projectPartitions` enabled, disable `projectPartitions` in Obsidian Prism first to avoid two sidebar controllers mounting simultaneously.

### Option 2: Build Distributable `.zip` / 打包分发

```bash
npm run build:zip
```

Generates `dist/antigravity-project-sidebar-v1.0.0.zip` ready for distribution or AGY Dock import.

---

## Development & Testing / 开发与测试

```bash
npm test
```

### Project Structure

```text
├── plugin.json                # Antigravity plugin manifest
├── assets/logo.svg            # Plugin icon
├── client/                    # Browser-side injected UI & Redux/React host bridge
│   ├── partitions-ui.js
│   ├── partitions-host.js
│   └── partitions-client.js
├── sidecars/daemon/           # Zero-dependency Node.js CDP sidecar
│   ├── sidecar.json
│   ├── main.mjs
│   ├── rpc-handler.mjs
│   └── store.mjs
├── scripts/                   # Local install & zip packaging scripts
└── test/                      # Unit tests
```

## License

[MIT](./LICENSE)
