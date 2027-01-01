<div align="center">
  <img src="docs/assets/master-of-project-icon.png" alt="Master Of Project icon" width="128" height="128" />
  <h1>Master Of Project</h1>
  <p><strong>A self-hosted multi-agent &amp; multi-machine workspace for coding and AI research.</strong></p>
  <p><strong>面向编程与 AI 科研的自托管多 Agent、多设备统一工作台。</strong></p>

  <p>
    <a href="https://github.com/z2964141870-debug/Master-Of-Project/releases/latest">
      <img src="https://img.shields.io/github/v/release/z2964141870-debug/Master-Of-Project?label=release&amp;color=0f766e" alt="Latest release" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-Apache--2.0-2563eb" alt="Apache-2.0 License" />
    </a>
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Android-475569" alt="Platforms" />
    <img src="https://img.shields.io/badge/backend-self--hosted-ea580c" alt="Self-hosted backend" />
    <a href="https://github.com/ZhengyiLuo/AgentsDock">
      <img src="https://img.shields.io/badge/based%20on-AgentsDock-0ea5e9" alt="Based on AgentsDock" />
    </a>
  </p>

  <p>
    <a href="#english"><strong>English</strong></a>
    ·
    <a href="#简体中文"><strong>简体中文</strong></a>
    ·
    <a href="https://github.com/z2964141870-debug/Master-Of-Project/releases/latest">Downloads / 下载</a>
    ·
    <a href="#copyright-license--legal-notices">License &amp; Attribution / 版权与许可</a>
  </p>
</div>

---

<a id="english"></a>

## English

**Master Of Project** is a derivative open-source distribution built on top of [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock) (Apache-2.0). It brings **Claude Code**, **Codex**, **Antigravity**, **Cursor**, **OpenCode**, and **Gemini** into one cross-platform workspace, tailored for people managing multiple remote GPU servers and WSL2 machines.

### Highlights

- **Unified Multi-Agent Workspace** — Switch cleanly between Claude Code, Codex, Antigravity, Cursor, OpenCode, and Gemini across multiple self-hosted servers from macOS, Windows, or Android.
- **Unified Relay Hub** — Create, edit, delete, live-probe, and one-click apply custom API relays directly inside the app (leaving the key blank preserves the stored key on edit). Keeps read-only interop with existing CC Switch databases.
- **Multi-Machine Read-Only Management** — Inspect CPU, RAM, GPU/VRAM telemetry (NVIDIA & AMD/WSL2), running processes, and caretaker review reports without touching live training jobs or project directories. Includes honest cross-machine workload recommendations.
- **Scientific Reading Experience** — Stream remote images, PDFs, and Markdown directly from remote servers without downloading first. Includes **image zoom & drag-to-pan (25%–500%)** and a collapsible **Markdown/README outline (TOC)**.
- **On-Demand Remote WSL2 Wake** — Optionally configure `wakeSshHost` and `wakeWslDistro` per server profile so sleeping WSL2 hosts can be revived with one click (or automatically on switch). No personal hosts are hardcoded.
- **Plain-Language Replies (`plain_replies_v1`)** — Concise, conclusion-first Chinese reply guidelines inspired by [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh) (MIT). Expand details only when you ask.

### Downloads

Get the latest pre-built packages from the [Releases page](https://github.com/z2964141870-debug/Master-Of-Project/releases/latest):

| Platform | Package | Notes |
| --- | --- | --- |
| macOS (Apple Silicon) | `Master-Of-Project-macOS-arm64-99.zip` | Ad-hoc signed local build. Unzip and drag to `/Applications/`. If Gatekeeper blocks it, run `xattr -dr com.apple.quarantine "/Applications/Master Of Project.app"`. |
| Windows (x64) | `Master-Of-Project-Windows-x64-99.zip` | Unsigned portable build with isolated user-data marker. Extract to a new folder and run `Master Of Project.exe`. |
| Android (ARM64) | `Master-Of-Project-Android-arm64-v16.apk` | Sideload APK (`arm64-v8a`, API 24+). Signed with the same v2 certificate as prior candidate builds. |

Verify downloads against the attached `SHA256SUMS.txt`.

### Quick Start

1. **Run the server** (`AgentsServer`) on each machine you control — see [server/README.md](server/README.md).
2. **Open Master Of Project** on macOS, Windows, or Android.
3. **Add your server URL and access token** (over LAN or Tailscale).
4. **Configure your agents or custom relays** under **Settings → My Agents**.
5. *(Optional)* Add `wakeSshHost` and `wakeWslDistro` to a sleeping WSL2 profile in your local settings to enable the one-click wake button.

### Build from Source

Requires Git, **Node.js 24**, and **pnpm 11.9.0** (`electron/`), plus Python 3.10+ (`server/`).

```sh
# Desktop (macOS / Windows / Linux)
cd electron
pnpm install
pnpm typecheck
pnpm test
pnpm build

# Server unit tests
cd ../server
.venv/bin/python -m unittest discover -s tests -p "test_*.py"
```

---

<a id="简体中文"></a>

## 简体中文

**Master Of Project** 是基于开源项目 [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)（Apache-2.0）二次开发的自托管多 Agent、多设备统一工作台。将 **Claude Code**、**Codex**、**Antigravity**、**Cursor**、**OpenCode** 与 **Gemini** 整合进同一个桌面与移动端界面，适合同时管理多台 GPU 服务器和 WSL2 开发机的个人与科研用户。

### 核心功能

- **多 Agent 统一工作台**：在 macOS、Windows、Android 上随时切换多台远端服务器与六大 Agent 后端。
- **大一统中转站管理（Unified Relay Hub）**：应用内直接**新增、编辑、删除、测活、一键应用**自定义 API 中转站（编辑时留空密钥自动保留旧 Key），同时保留对已有 CC Switch 数据库的只读切换兼容。
- **多机只读管理与大管家**：查看 CPU、内存、GPU/显存（支持 NVIDIA 及 AMD/WSL2）、进程状态与管家审查报告，默认只读不干扰训练；自带基于真实遥测的**跨机任务建议**（训练 / 仿真 / 日常归档）。
- **远端科研阅读体验**：无需提前下载，直接流畅预览远端服务器上的图片、PDF 和 README。支持**图片缩放拖拽（25%–500% / 滚轮缩放 / 适配窗口）**和可收起的 **README 目录大纲**。
- **WSL2 按需唤醒**：支持在本地服务器配置中可选填写 `wakeSshHost` 与 `wakeWslDistro`，WSL2 休眠时支持一键「复活 WSL2」或切换时自动唤醒。源码中不含任何个人主机信息。
- **先说人话（`plain_replies_v1`）**：参考 [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh)（MIT）编写的精简回复规则，日常问题先给结论，追问再展开细节。

### 下载安装

前往 [Releases 页面](https://github.com/z2964141870-debug/Master-Of-Project/releases/latest) 下载：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS (Apple Silicon) | `Master-Of-Project-macOS-arm64-99.zip` | 本机临时签名包。解压拖入 `/Applications/`；若系统拦截，执行 `xattr -dr com.apple.quarantine "/Applications/Master Of Project.app"`。 |
| Windows (x64) | `Master-Of-Project-Windows-x64-99.zip` | 便携免安装版（未做 Authenticode 签名，默认隔离数据目录）。解压到新目录运行 `Master Of Project.exe`。 |
| Android (ARM64) | `Master-Of-Project-Android-arm64-v16.apk` | 侧载安装包（`arm64-v8a`，最低 API 24），与前版使用同一 v2 签名证书，支持覆盖升级保留数据。 |

下载后可用附件中的 `SHA256SUMS.txt` 校验完整性。

### 快速上手

1. 在你控制的机器上部署并启动后端服务（参考 [server/README.md](server/README.md)）。
2. 打开 **Master Of Project** 客户端（macOS / Windows / Android）。
3. 填入局域网或 Tailscale 地址与访问令牌完成连接。
4. 在 **设置 → My Agents** 中配置官方登录或自建中转站。
5. *(可选)* 给允许空闲休眠的 WSL2 配置添加本地 `wakeSshHost` / `wakeWslDistro`，即可启用一键唤醒。

---

<a id="copyright-license--legal-notices"></a>

## Copyright, License & Legal Notices / 版权、许可证与免责声明

### 1. Upstream Attribution / 上游项目署名

This repository is a derivative work based on **[AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)**.

- **Original Work**: AgentsDock — Copyright 2026 **Zhengyi Luo** and contributors.
- **License**: [Apache License 2.0](LICENSE) (unmodified).
- **Modified Notice**: See [NOTICE](NOTICE) for full upstream notices and the Apache-2.0 §4(b) summary of changes made in **Master Of Project** (rebranding, custom icon, unified relay management, read-only multi-machine management helpers, cross-machine task recommendations, WSL2 wake support, image zoom/pan, Markdown outline, and plain-language reply guidelines).

本项目基于 **[AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)**（原作者：**Zhengyi Luo** 及贡献者，版权年份 2026）按 **Apache License 2.0** 协议进行二次开发与分发，完整保留原仓库 [LICENSE](LICENSE) 与 [NOTICE](NOTICE) 署名，并在 [NOTICE](NOTICE) 中明确列出了本项目的所有主要修改内容。

### 2. Third-Party Credits / 第三方组件与致谢

- **Plain-language reply guidelines** (`plain_replies_v1`) are inspired by **[RocStone/roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh)** (MIT License; attributed to Peter Yang, norangehere, and RocStone).
- **Expo template** (`mobile-react/LICENSE`): MIT License, Copyright 650 Industries, Inc. (Expo).
- **SwiftTerm**, `agentsdock-native-video`, `agentsdock-native-terminal`, and `agentsdock-android-updater`: retain their respective MIT licenses as documented in [NOTICE](NOTICE).
- **Gemini icon** (`electron/src/renderer/public/backend-gemini.svg`): unmodified Google asset identifying provider support; not covered by Apache-2.0.
- All other dependencies remain governed by their own licenses.

### 3. Non-Affiliation & Trademark Disclaimer / 非官方隶属与商标声明

- **Master Of Project** is an independent personal/community fork and is **not** affiliated with, endorsed by, or sponsored by **Zhengyi Luo / AgentsDock**, **Anthropic (Claude)**, **OpenAI (Codex)**, **Google (Gemini / Antigravity)**, **Cursor**, or **OpenCode**.
- All product names, logos, and brands are property of their respective owners and are used strictly for identification and interoperability.
- Users are solely responsible for complying with the terms of service of any third-party AI provider or relay they connect to, and for keeping their own API keys and server credentials private.

本项目为独立二次开发版本，与 **AgentsDock**、**Anthropic**、**OpenAI**、**Google**、**Cursor**、**OpenCode** 等均无隶属、背书或赞助关系；相关商标均归各自权利人所有。使用者需自行遵守所接入第三方服务的条款，并妥善保管个人 API Key 与服务器令牌。

### 4. Warranty Disclaimer / 免责声明（Apache-2.0 §7–8）

> Licensed under the Apache License, Version 2.0. Unless required by applicable law or agreed to in writing, this software is distributed on an **"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND**, either express or implied. In no event shall the authors or copyright holders be liable for any damages arising from the use of this software.
>
> 本软件按 Apache-2.0 协议以“**原样（AS IS）**”提供，不附带任何明示或默示担保。作者及版权持有人不对使用本软件产生的任何直接或间接损失承担责任。
