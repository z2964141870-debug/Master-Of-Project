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

**Master Of Project** is a derivative open-source distribution built on top of [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock) (Apache-2.0). It brings **Claude Code**, **Codex**, **Antigravity**, **Cursor**, **OpenCode**, and **Gemini** into one cross-platform workspace, tailored for people managing multiple remote GPU servers and WSL2 machines.

### Highlights

- **Unified Multi-Agent Workspace** — Switch cleanly between Claude Code, Codex, Antigravity, Cursor, OpenCode, and Gemini across multiple self-hosted servers from macOS, Windows, or Android.
- **Unified Relay Hub** — Create, edit, delete, live-probe, and one-click apply custom API relays directly inside the app (leaving the key blank preserves the stored key on edit). Keeps read-only interop with existing CC Switch databases.
- **Multi-Machine Read-Only Management** — Inspect CPU, RAM, GPU/VRAM telemetry (NVIDIA & AMD/WSL2), running processes, and caretaker review reports without touching live training jobs or project directories. Includes honest cross-machine workload recommendations.
- **Scientific Reading Experience** — Stream remote images, PDFs, and Markdown directly from remote servers without downloading first. Includes **image zoom & drag-to-pan (25%–500%)** and a collapsible **Markdown/README outline (TOC)**.
- **On-Demand Remote WSL2 Wake** — Optionally configure `wakeSshHost` and `wakeWslDistro` per server profile so sleeping WSL2 hosts can be revived with one click (or automatically on switch). No personal hosts are hardcoded.
- **Plain-Language Replies (`plain_replies_v1`)** — Concise, conclusion-first Chinese reply guidelines inspired by [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh) (MIT). Expand details only when you ask.

### Architecture at a Glance

```mermaid
flowchart LR
  subgraph Clients["Clients (macOS · Windows · Android)"]
    UI["Master Of Project UI\nWorkspace · Reader · Relay Hub · Machine Mgmt"]
  end

  subgraph Net["Private Network"]
    TS["LAN / Tailscale\n(No public port exposure)"]
  end

  subgraph Server["Self-Hosted Server (Linux · WSL2 · macOS)"]
    API["FastAPI Server\n:7850 + Token Auth"]
    Relay["Unified Relay Hub\n0600 store · probe · apply"]
    Caretaker["Machine Caretaker Layer\nRead-only dossiers · Telemetry · Handoff"]
    Wake["On-Demand Wake\n(optional SSH / WSL2)"]
  end

  subgraph Agents["Agent Backends"]
    CLIs["Claude Code · Codex · Antigravity\nCursor · OpenCode · Gemini"]
  end

  UI <--> TS <--> API
  API --> Relay
  API --> Caretaker
  UI -. "Revive WSL2" .-> Wake
  API --> CLIs
```

### Feature Deep-Dives (Click to Expand)

<details>
<summary><strong>1. Machine Caretaker System — Read-Only Governance &amp; Cross-Agent Continuity</strong></summary>

Designed for people who leave real projects and training runs on remote machines and want an AI assistant that **helps inspect without breaking anything**.

- **Read-only project &amp; environment dossiers**: Scans projects, Python/virtual environments, GPU availability, and disk headroom without modifying research folders, legacy environments, or live jobs.
- **4-file memory handoff**: Keeps structured, concise caretaker notes separated into goal, current state, rules/redlines, and history — making it easy to hand work off cleanly between sessions or agents.
- **Fail-closed, non-self-approval governance**: Caretaker agents survey, index, and propose plans; they do **not** self-approve destructive edits or silently alter protected directories.
- **5-gate controlled execution model (verified drill)**: Separates execution behind preview → SHA256 plan approval &amp; drift guard → atomic snapshot → protected-path refusal &amp; auto-rollback → idempotent rollback.
- **Cross-Agent continuation (`Switch Agent`)**: Switch a conversation from one agent/model to another while carrying forward concise context and reply-style rules.

</details>

<details>
<summary><strong>2. Multi-Machine Telemetry &amp; Cross-Machine Workload Recommendations</strong></summary>

One panel to keep tabs on multiple GPU boxes, laptops, and WSL2 workstations:

- **NVIDIA &amp; AMD/WSL2 telemetry**: Displays CPU, RAM, GPU/VRAM utilization, disk space, and active processes per host.
- **Honest status reporting**: When a host is sleeping, unreachable, or missing a metric, the panel explicitly reports it as unavailable or degraded instead of showing misleading zeros or assuming a training run crashed.
- **Cross-machine task suggestions**: Offers practical guidance across connected machines — distinguishing CUDA GPU training hosts, AMD/simulation/compute nodes, and light dev or archiving machines.
- **Quick machine switching**: Jump between server profiles from the top bar without losing your reading or chat context.

</details>

<details>
<summary><strong>3. Unified Relay Hub &amp; CC Switch Interoperability</strong></summary>

Stop juggling scattered config files across CLIs:

- **In-app CRUD, live probe &amp; one-click apply**: Manage custom API relay profiles for **Claude Code**, **Codex**, **OpenCode**, and **Gemini** directly under **Settings → My Agents → Unified Relay Hub**.
- **Server-side credential isolation**: Secrets live in an atomic `0700`/`0600` store on the server. When editing a profile, leaving the API key blank preserves the existing stored key.
- **Safety guards**: Explicit confirmation (`confirm_http`) before applying non-HTTPS relay endpoints; live connectivity probing before switching.
- **Protocol clarity**: Codex CLI natively speaks OpenAI `/v1/responses`; OpenCode supports `chat_completions`, `responses`, and `anthropic`.
- **CC Switch read-only interop**: Safely reads existing CC Switch databases via read-only snapshot interop so you can switch existing profiles without corrupting upstream state.

</details>

<details>
<summary><strong>4. Remote Scientific Reading Experience (Images · PDFs · READMEs)</strong></summary>

Read plots, papers, and repository docs directly off remote servers without downloading them first:

- **Markdown &amp; README viewer**: Renders remote relative images, math formulas (**KaTeX**), and a collapsible **table-of-contents (TOC) outline** for long research READMEs.
- **Image viewer**: Supports **25%–500% zoom**, scroll-wheel zoom, **drag-to-pan**, one-click **Fit reset**, and TIFF images — ideal for inspecting high-res figures and ablation plots.
- **Streaming PDF viewer**: Built on the upstream AgentsDock streaming reader so long papers open smoothly over LAN or Tailscale.

</details>

<details>
<summary><strong>5. On-Demand Remote WSL2 Wake &amp; Plain-Language Replies (<code>plain_replies_v1</code>)</strong></summary>

- **Wake sleeping WSL2 hosts**: Optionally configure `wakeSshHost` and `wakeWslDistro` per server profile in your local client settings. Clicking **Revive WSL2** (or switching to an offline/retrying WSL2 host, throttled to once per 30s) wakes it remotely via SSH. No personal hosts or IPs are hardcoded in the repository.
- **Recommended idle tuning**: Setting `vmIdleTimeout=1800000` (under `[wsl2]`) and `instanceIdleTimeout=1800000` (under `[general]`) in `%USERPROFILE%\.wslconfig` keeps WSL2 alive for 30 minutes before sleeping.
- **Plain-language replies (`plain_replies_v1`)**: Inspired by [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh) (MIT), server-side reply rules guide agents to give short, conclusion-first answers without fluff — expand technical detail only when you ask. Backward-compatible with legacy style markers.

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

The desktop/mobile app connects to a self-hosted **server** running on each machine where your agents and files live. Native Windows server hosting is not supported — on Windows, run the server inside **WSL2 Ubuntu**.

#### 1. Prerequisites (on the server machine)

- **OS**: Linux (with `systemctl --user`), WSL2 Ubuntu, or Apple Silicon macOS.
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

**Master Of Project** 是基于开源项目 [AgentsDock](https://github.com/ZhengyiLuo/AgentsDock)（Apache-2.0）二次开发的自托管多 Agent、多设备统一工作台。将 **Claude Code**、**Codex**、**Antigravity**、**Cursor**、**OpenCode** 与 **Gemini** 整合进同一个桌面与移动端界面，适合同时管理多台 GPU 服务器和 WSL2 开发机的个人与科研用户。

### 核心功能

- **多 Agent 统一工作台**：在 macOS、Windows、Android 上随时切换多台远端服务器与六大 Agent 后端。
- **大一统中转站管理（Unified Relay Hub）**：应用内直接**新增、编辑、删除、测活、一键应用**自定义 API 中转站（编辑时留空密钥自动保留旧 Key），同时保留对已有 CC Switch 数据库的只读切换兼容。
- **多机只读管理与大管家**：查看 CPU、内存、GPU/显存（支持 NVIDIA 及 AMD/WSL2）、进程状态与管家审查报告，默认只读不干扰训练；自带基于真实遥测的**跨机任务建议**（训练 / 仿真 / 日常归档）。
- **远端科研阅读体验**：无需提前下载，直接流畅预览远端服务器上的图片、PDF 和 README。支持**图片缩放拖拽（25%–500% / 滚轮缩放 / 适配窗口）**和可收起的 **README 目录大纲**。
- **WSL2 按需唤醒**：支持在本地服务器配置中可选填写 `wakeSshHost` 与 `wakeWslDistro`，WSL2 休眠时支持一键「复活 WSL2」或切换时自动唤醒。源码中不含任何个人主机信息。
- **先说人话（`plain_replies_v1`）**：参考 [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh)（MIT）编写的精简回复规则，日常问题先给结论，追问再展开细节。

### 架构总览

```mermaid
flowchart LR
  subgraph Clients["客户端（macOS · Windows · Android）"]
    UI["Master Of Project 界面\n工作台 · 阅读器 · 中转站 · 机器管理"]
  end

  subgraph Net["私有网络"]
    TS["局域网 / Tailscale\n（不暴露公网端口）"]
  end

  subgraph Server["自托管服务端（Linux · WSL2 · macOS）"]
    API["FastAPI 服务端\n:7850 + Token 鉴权"]
    Relay["大一统中转站\n0600 隔离存储 · 测活 · 一键应用"]
    Caretaker["大管家只读层\n环境档案 · 硬件遥测 · 交接记录"]
    Wake["按需唤醒\n（可选 SSH / WSL2）"]
  end

  subgraph Agents["Agent 后端"]
    CLIs["Claude Code · Codex · Antigravity\nCursor · OpenCode · Gemini"]
  end

  UI <--> TS <--> API
  API --> Relay
  API --> Caretaker
  UI -. "复活 WSL2" .-> Wake
  API --> CLIs
```

### 功能详解（点击展开）

<details>
<summary><strong>1. 机器大管家体系 — 只读治理、交接与跨 Agent 接力</strong></summary>

专为“远端机器上跑着真实项目和训练任务、不希望 AI 乱动环境”的场景设计：

- **只读项目与环境档案**：摸底远端项目目录、虚拟环境、显卡和磁盘余量，不碰已有研究目录、旧环境或运行中的任务。
- **四文件记忆交接**：把目标、现状、规则红线和历史记录拆成简洁清晰的结构化笔记，跨会话、跨 Agent 交接不再丢上下文。
- **只读审查与不自批治理**：大管家默认只做调查、建索引和提方案，禁止自己审批高风险改动，也不静默写入受保护目录。
- **五道门控安全执行模型（已完成沙箱演练）**：按「预览 → 计划 SHA256 审批与漂移校验 → 原子快照 → 禁区拦截与出错自动回滚 → 幂等一键回滚」隔离风险。
- **跨 Agent 无缝接力（更换 Agent）**：在会话中随时切换其他 Agent/模型，自动带走精简上下文与回复风格约束。

</details>

<details>
<summary><strong>2. 多机监控与跨机任务建议</strong></summary>

在一个界面里统一查看多台 GPU 主机、笔记本与 WSL2 开发机：

- **NVIDIA 与 AMD/WSL2 遥测**：查看各机 CPU、内存、GPU/显存占用、磁盘与关键进程状态。
- **诚实报错不瞎猜**：机器休眠、断联或某项指标采集不到时，直接标明“不可用 / 降级”，绝不显示假 0 或乱判训练崩溃。
- **跨机任务建议**：结合各机真实硬件状态给出分工提示（区分 CUDA 训练机、AMD/仿真算力机、轻量开发与归档机）。
- **顶部快速切机**：多台服务器间一键切换，尽量保留当前阅读与对话上下文。

</details>

<details>
<summary><strong>3. 大一统中转站管理与 CC Switch 兼容</strong></summary>

告别在各种配置文件里来回改 Base URL 和 Key：

- **应用内全流程管理**：在 **设置 → My Agents → 中转站管理（大一统）** 直接新增、编辑、删除、测活、一键应用 **Claude Code / Codex / OpenCode / Gemini** 的自定义中转站。
- **服务端密钥隔离**：凭证以 `0700`/`0600` 原子文件保存在服务端；编辑配置时**留空密钥会自动保留旧 Key**。
- **安全与协议提示**：明文 HTTP 中转地址需显式确认（`confirm_http`）；同时明确 Codex CLI 原生仅支持 OpenAI `/v1/responses`，OpenCode 支持 `chat_completions`、`responses`、`anthropic`。
- **只读兼容 CC Switch**：通过只读快照安全读取已有 CC Switch 数据库，不破坏原有数据。

</details>

<details>
<summary><strong>4. 远端科研阅读体验（图片 · PDF · README）</strong></summary>

不用把文件下载到本地，直接流畅看远端服务器上的实验图、论文和文档：

- **Markdown / README 阅读**：原生渲染远端相对路径图片与 **KaTeX** 数学公式，新增可收起的 **目录大纲（TOC）**，长篇 README 跳转更省心。
- **图片预览器**：支持 **25%–500% 缩放**、滚轮缩放、**鼠标拖拽平移**、一键**适配窗口**及 TIFF 格式，看消融图和高分图更顺手。
- **流式 PDF 阅读器**：继承自上游 AgentsDock 的流式预览能力，在局域网或 Tailscale 下顺滑翻阅论文。

</details>

<details>
<summary><strong>5. WSL2 按需复活与「先说人话」规则（<code>plain_replies_v1</code>）</strong></summary>

- **一键复活 WSL2**：可在本地客户端配置中为 WSL2 服务器可选填写 `wakeSshHost` 与 `wakeWslDistro`。休眠时可点侧边栏或机器管理页的 **「复活 WSL2」**，切换遇到离线时也会按 30 秒冷却自动唤醒。仓库源码不含任何个人主机信息。
- **建议空闲时长调优**：在 Windows `C:\Users\<你的用户名>\.wslconfig` 中设置 `[wsl2]` 下 `vmIdleTimeout=1800000` 和 `[general]` 下 `instanceIdleTimeout=1800000`，让 WSL2 空闲 30 分钟再休眠。
- **先说人话（<code>plain_replies_v1</code>）**：灵感源自 [roc-no-ai-slop-zh](https://github.com/RocStone/roc-no-ai-slop-zh)（MIT），约束 Agent 先给结论、少堆数字和废话，你要看细节再展开；并向后兼容旧版风格标记。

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

桌面端和手机端都需要连接到一台运行**服务端**的机器（代码、终端和 Agent CLI 都跑在服务端上）。Windows 本机不直接跑服务端，**请在 WSL2 Ubuntu 里安装**。

#### 1. 准备环境（只在跑 Agent 的机器上装）

- **系统**：Linux（支持 `systemctl --user`）、WSL2 Ubuntu 或 Apple Silicon macOS。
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
- *备选说明*：也可以用上游官方命令 `npm install -g agentsdock` 装原版基础服务端，但**大一统中转站管理、机器管理扩展、Antigravity 和「先说人话」规则**需要用上面源码脚本安装才会生效。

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

This project is proudly a "shoulders-of-giants" mashup standing on awesome open-source work. Huge respect and gratitude to every author and maintainer below:

本项目是站在众多优秀开源项目肩膀上的“大杂烩”个人整合版，向以下全部原作者与维护者致敬：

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
