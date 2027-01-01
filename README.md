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
    <a href="#standing-on-the-shoulders-of-giants--致敬与灵感来源">Acknowledgements / 致敬</a>
    ·
    <a href="#copyright-license--legal-notices">License / 版权与许可</a>
  </p>
</div>

> **IMPORTANT — Extension of AgentsDock / 声明：本项目是 AgentsDock 的开源扩展版本**
>
> **Master Of Project** is a **personal open-source extension and derivative build** of **[AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)** by **Zhengyi Luo** and contributors (Apache License 2.0). All credit for the original architecture, desktop/mobile UI foundation, self-hosted server, workspace editor, and Team Hub belongs to **AgentsDock** and the open-source projects acknowledged below. **Please visit and star the original [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock) repository first!**
>
> **Master Of Project** 是基于 **[AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)**（原作者：**Zhengyi Luo** 及贡献者，Apache-2.0 协议）的**个人开源扩展与二次开发整合版**，并非原创替代或抄袭。核心架构、桌面与移动端基础界面、自托管服务端、工作区编辑器及团队网络全部归功于上游 **AgentsDock** 与下列优秀开源项目。**请优先前往原仓库 [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock) 点亮 Star 支持原作者！**

---

<a id="english"></a>

## English

**Master Of Project** is a derivative open-source distribution built on top of [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock) (Apache-2.0). It integrates **Claude Code**, **Codex**, **Antigravity**, **Cursor**, **OpenCode**, and **Gemini** into a single cross-platform workspace for managing remote GPU servers and WSL2 environments. Native Windows server support is **coming soon** — on Windows, run the server inside **WSL2 Ubuntu** for now.

### Highlights

- **Unified Multi-Agent Workspace** — Switch between Claude Code, Codex, Antigravity, Cursor, OpenCode, and Gemini across multiple self-hosted servers on macOS, Windows, and Android.
- **Unified Relay Hub** — Create, edit, delete, probe, and apply custom API relay profiles inside the app (leaving the API key blank preserves the stored key on edit). Retains read-only compatibility with existing CC Switch databases.
- **Multi-Machine Read-Only Management** — Inspect CPU, RAM, GPU/VRAM telemetry (NVIDIA and AMD/WSL2), running processes, and caretaker reports without modifying live jobs or project directories. Includes hardware-aware cross-machine workload suggestions.
- **Remote Document & Image Preview** — View remote images, PDFs, and Markdown files directly from the server without downloading them locally. Supports **image zoom & drag-to-pan (25%–500%)** and a collapsible **Markdown/README outline (TOC)**.
- **On-Demand Remote WSL2 Wake** — Optionally configure `wakeSshHost` and `wakeWslDistro` per server profile to wake sleeping WSL2 hosts manually or automatically on switch. No personal hosts are hardcoded.
- **Concise Reply Guidelines (`plain_replies_v1`)** — Optional server-side prompt guidelines inspired by [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh) (MIT) that prioritize direct conclusions and expand technical details on request.

### Architecture

<p align="center">
  <img src="docs/assets/architecture.png" alt="Master Of Project Architecture" width="100%" />
</p>

### Feature Details

<details>
<summary><strong>1. Machine Caretaker System — Read-Only Inspection &amp; Cross-Agent Continuity</strong></summary>

- **Read-only project &amp; environment dossiers**: Indexes project directories, Python virtual environments, GPU availability, and disk headroom without modifying project files, existing environments, or running jobs.
- **4-file memory handoff**: Organizes caretaker notes into goal, current state, rules/constraints, and history for structured handoffs across sessions and agents.
- **Non-self-approval governance**: Caretaker agents survey, index, and draft proposals; they do not self-approve destructive changes or write silently into protected paths.
- **5-gate controlled execution model (verified in sandbox drill)**: Gates changes through preview → SHA256 plan approval &amp; drift guard → atomic snapshot → protected-path refusal &amp; auto-rollback → idempotent rollback.
- **Cross-Agent continuation (`Switch Agent`)**: Transfers concise context and reply-style guidelines when switching a session to another agent or model.

</details>

<details>
<summary><strong>2. Multi-Machine Telemetry &amp; Cross-Machine Workload Guidance</strong></summary>

- **NVIDIA &amp; AMD/WSL2 telemetry**: Reports CPU, RAM, GPU/VRAM utilization, disk capacity, and active processes per host.
- **Explicit degraded states**: Displays offline, sleeping, or unavailable metrics directly instead of falling back to zero values or guessing job failures.
- **Hardware-aware cross-machine suggestions**: Separates connected hosts by observed capability (CUDA training, AMD/simulation compute, and lightweight dev/archiving).
- **Quick host switching**: Switches between server profiles from the sidebar while preserving open reader or chat context.

</details>

<details>
<summary><strong>3. Unified Relay Hub &amp; CC Switch Interoperability</strong></summary>

- **In-app profile management**: Create, edit, delete, probe, and apply custom API relays for **Claude Code**, **Codex**, **OpenCode**, and **Gemini** under **Settings → My Agents → Unified Relay Hub**.
- **Server-side credential isolation**: Stores credentials in an atomic `0700`/`0600` file on the server. Leaving the API key blank when editing preserves the existing secret.
- **Transport &amp; protocol guards**: Requires explicit confirmation (`confirm_http`) before applying non-HTTPS relay endpoints. Codex CLI natively uses OpenAI `/v1/responses`; OpenCode supports `chat_completions`, `responses`, and `anthropic`.
- **CC Switch read-only interop**: Reads existing CC Switch databases via read-only snapshots without mutating upstream state.

</details>

<details>
<summary><strong>4. Remote Document &amp; Image Preview</strong></summary>

- **Markdown &amp; README viewer**: Renders remote relative images, **KaTeX** equations, and a collapsible **table-of-contents (TOC)** outline.
- **Image viewer**: Supports **25%–500% zoom**, scroll-wheel zoom, **drag-to-pan**, **Fit** reset, and TIFF images.
- **Streaming PDF viewer**: Uses the upstream AgentsDock streaming PDF reader for direct preview over LAN or Tailscale.

</details>

<details>
<summary><strong>5. On-Demand Remote WSL2 Wake &amp; Concise Reply Guidelines (<code>plain_replies_v1</code>)</strong></summary>

- **Remote WSL2 wake**: Optional per-profile `wakeSshHost` and `wakeWslDistro` settings allow manual revival (**Revive WSL2**) or automatic wake-on-switch (throttled to once per 30s) over SSH. No personal hosts or IPs are included in the repository.
- **WSL2 idle tuning**: Setting `vmIdleTimeout=1800000` (under `[wsl2]`) and `instanceIdleTimeout=1800000` (under `[general]`) in `%USERPROFILE%\.wslconfig` extends idle timeout to 30 minutes.
- **Concise reply guidelines (`plain_replies_v1`)**: Applies server-side guidelines inspired by [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh) (MIT) to lead with conclusions and defer detail until requested, while remaining backward-compatible with legacy style markers.

</details>

### Downloads

Get the latest pre-built packages from the [Releases page](https://github.com/z2964141870-debug/Master-Of-Project/releases/latest):

| Platform | Package | Notes |
| --- | --- | --- |
| macOS (Apple Silicon) | `Master-Of-Project-macOS-arm64-99.zip` | Ad-hoc signed local build. Unzip and drag to `/Applications/`. If Gatekeeper blocks it, run `xattr -dr com.apple.quarantine "/Applications/Master Of Project.app"`. |
| Windows (x64) | `Master-Of-Project-Windows-x64-99.zip` | Unsigned portable build with isolated user-data marker. Extract to a new folder and run `Master Of Project.exe`. |
| Android (ARM64) | `Master-Of-Project-Android-arm64-v16.apk` | Sideload APK (`arm64-v8a`, API 24+). Signed with the same v2 certificate as prior candidate builds. |

Verify downloads against the attached `SHA256SUMS.txt`.

### Server Installation & Setup

The desktop/mobile app connects to a self-hosted **server** running on each machine where your agents and files live. Native Windows server support is **coming soon** — on Windows, run the server inside **WSL2 Ubuntu** for now.

#### 1. Prerequisites (on the server machine)

- **OS**: Linux (with `systemctl --user`), WSL2 Ubuntu, or Apple Silicon macOS (Native Windows server: **coming soon**).
- **Tools**: **Node.js 22.14+**, [`uv`](https://docs.astral.sh/uv/getting-started/installation/), and `tmux`.
  - macOS: `brew install node uv tmux`
  - Ubuntu / WSL2: install Node.js 22+, `uv`, and `sudo apt install -y tmux`

#### 2. Install the Master Of Project Server (Recommended — full features)

Run as your normal user (without `sudo`):

```sh
git clone https://github.com/z2964141870-debug/Master-Of-Project.git
cd Master-Of-Project/server
./install.sh
```

The installer sets up an isolated Python environment, starts the server (default port **7850**), and prints your URL and access token.

- Show your token again: `./install.sh --show-token`
- Update later: `git pull --ff-only && ./install.sh`
- *Alternative (base compatibility only)*: `npm install -g agentsdock` installs the original upstream server — basic chat works, **but** Unified Relay Hub (`relay_hub_v1`), Antigravity integration, Machine Management extensions, and `plain_replies_v1` require the source install above.

#### 3. Windows / WSL2 Notes

- Run the commands above inside **WSL2 Ubuntu** (not PowerShell/CMD).
- Enable `systemd` in WSL2 and keep your access restricted to LAN or **Tailscale**.
- *(Optional)* Add `vmIdleTimeout=1800000` and `instanceIdleTimeout=1800000` in `%USERPROFILE%\.wslconfig` (30-minute idle sleep), then add `wakeSshHost` and `wakeWslDistro` to the server profile in your local client settings to enable one-click wake.

#### 4. Connect the App & Configure Agents

1. Open **Master Of Project** on macOS, Windows, or Android.
2. Enter the server address (**do not** use `127.0.0.1` from a phone/other machine — use your LAN or Tailscale IP) and paste the token from `./install.sh --show-token`.
3. Install/sign in to agent CLIs on the server, **or** add your custom API relays directly under **Settings → My Agents → Unified Relay Hub**.
4. **Security**: Never expose port `7850` directly to the public internet. Use localhost, private LAN, or Tailscale.

For full server reference, see [server/README.md](server/README.md).

<details>
<summary><strong>Build from Source (Desktop &amp; Server tests)</strong></summary>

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

</details>

---

<a id="简体中文"></a>

## 简体中文

**Master Of Project** 是基于开源项目 [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)（Apache-2.0）二次开发的自托管多 Agent、多设备统一工作台，整合 **Claude Code**、**Codex**、**Antigravity**、**Cursor**、**OpenCode** 与 **Gemini**，用于集中管理多台 GPU 服务器和 WSL2 开发环境。原生 Windows 服务端支持正在开发中（**Coming soon**），目前在 Windows 上请先通过 **WSL2 Ubuntu** 运行服务端。

### 核心功能

- **多 Agent 统一工作台**：在 macOS、Windows、Android 上切换多台自托管服务端与六大 Agent 后端。
- **大一统中转站管理（Unified Relay Hub）**：应用内支持自定义 API 中转站的**新增、编辑、删除、测活与应用**（编辑时留空密钥自动保留旧 Key），并保留对已有 CC Switch 数据库的只读兼容。
- **多机只读管理与大管家**：查看 CPU、内存、GPU/显存（NVIDIA 与 AMD/WSL2）、进程状态及管家审查报告，默认只读不修改运行中的任务；提供基于实时硬件状态的**跨机任务建议**。
- **远端文档与图像预览**：直接预览远端服务器上的图片、PDF 与 Markdown 文件，无需提前下载。支持**图片缩放拖拽（25%–500% / 滚轮缩放 / 适配窗口）**和可收起的 **README 目录大纲（TOC）**。
- **WSL2 按需唤醒**：支持在本地服务器配置中可选填写 `wakeSshHost` 与 `wakeWslDistro`，WSL2 休眠时支持手动「复活 WSL2」或切换时自动唤醒。仓库中不含任何个人主机信息。
- **精简回复规范（`plain_replies_v1`）**：参考 [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh)（MIT）编写的服务端回复规则，默认优先给出结论，按需展开细节。

### 架构概览

<p align="center">
  <img src="docs/assets/architecture.png" alt="Master Of Project Architecture" width="100%" />
</p>

### 功能详情

<details>
<summary><strong>1. 机器大管家体系 — 只读检查、交接与跨 Agent 接力</strong></summary>

- **只读项目与环境档案**：索引远端项目目录、Python 虚拟环境、GPU 可用性与磁盘余量，不修改项目文件、已有环境或运行中的任务。
- **四文件记忆交接**：将管家记录拆分为目标、当前状态、规则约束与历史记录，便于跨会话与跨 Agent 结构化交接。
- **不自批治理约束**：大管家默认仅执行调查、索引与方案草拟，不自行审批高风险改动，也不静默写入受保护目录。
- **五道门控受控执行模型（已完成沙箱演练）**：按「预览 → 计划 SHA256 审批与漂移校验 → 原子快照 → 禁区拦截与出错自动回滚 → 幂等回滚」隔离变更风险。
- **跨 Agent 接力（更换 Agent）**：切换至其他 Agent 或模型时，同步携带精简上下文与回复规范。

</details>

<details>
<summary><strong>2. 多机监控与跨机任务建议</strong></summary>

- **NVIDIA 与 AMD/WSL2 遥测**：采集各节点 CPU、内存、GPU/显存占用、磁盘容量与活跃进程状态。
- **状态降级提示**：节点离线、休眠或部分指标不可用时直接显示降级状态，不以 0 值误报运行情况。
- **基于实时硬件状态的跨机任务建议**：按已连接节点的能力特征区分 CUDA 训练机、AMD/仿真算力节点与轻量开发/归档节点。
- **快捷节点切换**：通过侧栏在不同服务器配置间切换，保留当前阅读与会话上下文。

</details>

<details>
<summary><strong>3. 大一统中转站管理与 CC Switch 兼容</strong></summary>

- **应用内配置管理**：在 **设置 → My Agents → 中转站管理（大一统）** 中管理 **Claude Code / Codex / OpenCode / Gemini** 的自定义 API 中转站（新增、编辑、删除、测活、应用）。
- **服务端密钥隔离**：凭证以 `0700`/`0600` 原子文件保存在服务端；编辑配置时留空密钥自动保留已有 Key。
- **传输与协议校验**：应用非 HTTPS 中转地址前需显式确认（`confirm_http`）；Codex CLI 原生使用 OpenAI `/v1/responses`，OpenCode 支持 `chat_completions`、`responses` 与 `anthropic`。
- **CC Switch 只读兼容**：通过只读快照读取已有 CC Switch 数据库，不修改原有数据。

</details>

<details>
<summary><strong>4. 远端文档与图像预览</strong></summary>

- **Markdown / README 阅读器**：支持远端相对路径图片、**KaTeX** 公式渲染及可收起的 **目录大纲（TOC）**。
- **图片预览器**：支持 **25%–500% 缩放**、滚轮缩放、**拖拽平移**、**适配窗口**及 TIFF 格式。
- **流式 PDF 阅读器**：沿用上游 AgentsDock 的流式预览能力，通过局域网或 Tailscale 直接浏览论文。

</details>

<details>
<summary><strong>5. WSL2 按需唤醒与精简回复规范（<code>plain_replies_v1</code>）</strong></summary>

- **远端 WSL2 唤醒**：在本地客户端配置中为 WSL2 服务器可选填写 `wakeSshHost` 与 `wakeWslDistro`，支持手动点击 **「复活 WSL2」** 或切换至离线节点时按 30 秒冷却自动唤醒。仓库源码不含个人主机或 IP。
- **WSL2 空闲时长配置**：可在 Windows `C:\Users\<你的用户名>\.wslconfig` 中设置 `[wsl2]` 下 `vmIdleTimeout=1800000` 和 `[general]` 下 `instanceIdleTimeout=1800000`，将空闲超时延长至 30 分钟。
- **精简回复规范（<code>plain_replies_v1</code>）**：参考 [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh)（MIT），通过服务端规则引导 Agent 优先输出结论、按需展开细节，并兼容旧版风格标记。

</details>

### 下载安装

前往 [Releases 页面](https://github.com/z2964141870-debug/Master-Of-Project/releases/latest) 下载：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS (Apple Silicon) | `Master-Of-Project-macOS-arm64-99.zip` | 本机临时签名包。解压拖入 `/Applications/`；若系统拦截，执行 `xattr -dr com.apple.quarantine "/Applications/Master Of Project.app"`。 |
| Windows (x64) | `Master-Of-Project-Windows-x64-99.zip` | 便携免安装版（未做 Authenticode 签名，默认隔离数据目录）。解压到新目录运行 `Master Of Project.exe`。 |
| Android (ARM64) | `Master-Of-Project-Android-arm64-v16.apk` | 侧载安装包（`arm64-v8a`，最低 API 24），与前版使用同一 v2 签名证书，支持覆盖升级保留数据。 |

下载后可用附件中的 `SHA256SUMS.txt` 校验完整性。

### 服务端安装与接入教程

桌面端和手机端都需要连接到运行**服务端**的机器（代码、终端和 Agent CLI 在服务端运行）。原生 Windows 服务端支持正在开发中（**Coming soon**），目前在 Windows 上请先在 **WSL2 Ubuntu** 中安装服务端。

#### 1. 准备环境（在服务端机器上安装）

- **系统**：Linux（支持 `systemctl --user`）、WSL2 Ubuntu 或 Apple Silicon macOS（原生 Windows 服务端：**Coming soon**）。
- **工具**：**Node.js 22.14+**、[`uv`](https://docs.astral.sh/uv/getting-started/installation/)、`tmux`。
  - macOS：`brew install node uv tmux`
  - Ubuntu / WSL2：装好 Node.js 22+ 和 `uv`，再运行 `sudo apt install -y tmux`

#### 2. 一键安装 Master Of Project 服务端（推荐，功能完整）

用普通用户运行（**不要加 `sudo`**）：

```sh
git clone https://github.com/z2964141870-debug/Master-Of-Project.git
cd Master-Of-Project/server
./install.sh
```

脚本会自动创建独立 Python 环境并启动服务（默认端口 **7850**），完成后会打印**服务地址**和**访问令牌（Token）**。

- 忘记令牌时重新查看：`./install.sh --show-token`
- 以后升级服务端：`git pull --ff-only && ./install.sh`
- *备选说明*：也可以用上游官方命令 `npm install -g agentsdock` 装原版基础服务端，但**大一统中转站管理、机器管理扩展、Antigravity 和精简回复规范（`plain_replies_v1`）**需要用上面源码脚本安装才会生效。

#### 3. Windows / WSL2 服务端说明

- 上面三条命令请直接进 **WSL2 Ubuntu** 终端里运行，不要在 PowerShell/CMD 里跑。
- 跨设备连接请用局域网 IP 或 **Tailscale** 内网地址。
- *(可选)* 如果希望 WSL2 空闲 30 分钟再休眠，可在 Windows `C:\Users\<你的用户名>\.wslconfig` 里设置 `vmIdleTimeout=1800000` 和 `[general]` 下的 `instanceIdleTimeout=1800000`；在客户端配置中可选填 `wakeSshHost` 与 `wakeWslDistro` 即可启用一键「复活 WSL2」。

#### 4. 连接客户端并配置 Agent

1. 打开 macOS、Windows 或 Android 上的 **Master Of Project**。
2. 填入**服务地址**（手机/其他电脑连接时**不要填 `127.0.0.1`**，要填局域网或 Tailscale IP）和刚才拿到的 **Token**。
3. 在服务器上安装并登录需要的 Agent CLI，或者直接进客户端 **设置 → My Agents → 中转站管理（大一统）** 新增自己的 API 中转站。
4. **安全提醒**：千万不要把 `7850` 端口直接暴露到公网，只通过本机、局域网或 Tailscale 访问。

更详细的实例管理与故障排查见 [server/README.md](server/README.md)。

<details>
<summary><strong>从源码构建与运行测试（开发者可选）</strong></summary>

需要 Git、**Node.js 24**、**pnpm 11.9.0**（`electron/`）以及 Python 3.10+（`server/`）。

```sh
# 桌面端（macOS / Windows / Linux）
cd electron
pnpm install
pnpm typecheck
pnpm test
pnpm build

# 服务端单元测试
cd ../server
.venv/bin/python -m unittest discover -s tests -p "test_*.py"
```

</details>

---

<a id="standing-on-the-shoulders-of-giants--致敬与灵感来源"></a>

## Standing on the Shoulders of Giants / 致敬与灵感来源

This project builds on the following open-source projects and upstream contributors:

本项目基于以下开源项目与上游贡献者的工作构建与扩展：

| Project / 项目 | Authors & License / 作者与协议 | Role / 致敬与借鉴内容 |
| --- | --- | --- |
| **[AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)** | **Zhengyi Luo** & contributors · Apache-2.0 | **Upstream foundation / 核心上游底座**：desktop, mobile, server, workspace editor, streaming PDF/image preview, Team Hub, and security architecture. |
| **[roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh)** | Peter Yang, norangehere, RocStone · MIT | Inspiration for the concise, conclusion-first Chinese reply guidelines (`plain_replies_v1`). No skill package bundled. |
| **CC Switch** | Respective upstream authors | Inspiration for multi-provider relay switching workflow and read-only local database interoperability. |
| **LocalSend** | Respective upstream authors | Inspiration for the planned Tailnet/LAN artifact drop UX (design spec). |
| **Open-Source Ecosystem** | Respective licenses | Electron, React, Vite, CodeMirror 6, KaTeX, Expo, **SwiftTerm** (MIT), FastAPI, Tailscale, and the supported agent CLIs. |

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
