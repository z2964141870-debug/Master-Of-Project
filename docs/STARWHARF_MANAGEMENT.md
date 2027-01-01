# StarWharf machine management

StarWharf adds a machine view to AgentsDock. Choose a server, inspect its
directories and hardware, then compare what the server observed with what its
caretaker reported. Approval changes a reviewer's local project index only.
The management view cannot move project files, install dependencies, stop a
process, dispatch training or promote a caretaker.

This guide describes the development sources. The installed client and the
selected server may support different parts of the workflow.

## Talk to a caretaker on macOS

Select the machine, then choose **大管家** in the sidebar or **与大管家对话**
in machine management. Both open the original Antigravity chat. Its title
may still describe an earlier trial. The shortcut requires a unique live
session matching the active local review on this machine. A trial without a
binding still has a **管家工作台** where its files can be reviewed.

Opening that chat reads the published working notes and checks the task,
receipt and reply from the same machine. An incomplete or inconsistent
handoff gives a retry action. Use **刷新交接** for a new sample. The card
does not poll or supply hidden context. **预览交接** shows the exact text
that **加入草稿** will append after any current input. Inspect the combined
draft and send it yourself. The chat keeps its original permissions. An
excerpt or successful task receipt cannot confer approval for actions.

## Find a project on desktop

1. Open **机器管理** in the sidebar. When the sidebar is collapsed, use the
   gauge in the chat header. Choose a server at the top and check the hostname,
   operating system and sample time. A WSL2 view covers the Linux subsystem.
2. Start with **扫描命中目录** to see the latest scan. Search by name, full path,
   branch or project marker. Expand a row to distinguish an exact registration
   from a registered parent. Dependencies, examples and nested repositories
   can all contribute separate hits.
3. If a caretaker has submitted a valid register, open **候选课题** to see
   primary and shared work. **全部登记** includes the individual paths.
   **登记待确认** isolates unresolved register entries. **版本差异** compares
   two register drafts by full path. An entry missing from a draft may still exist on disk.
4. Use the star beside a path and select **已关注** to find it again in that
   server profile. **有改动** selects confirmed Git changes. Unknown Git
   state stays separate. The copy icon writes the complete path to the local
   clipboard. **清空** removes the current filters.
5. For historical evidence, open **管家补证** and enter a complete number such
   as `#7`. Numbers refer to the original sample order. Match the full path
   when comparing with a newer scan. Expand **查看同路径补证** in a register
   entry or **对照历史补证** in scan results to check the caretaker's reasoning.
   The evidence levels for a directory's role and topic can differ.
6. In **候选课题** or **管家补证**, use **目录待核** for unresolved
   non-cache paths, **缓存待核** for unresolved cache paths and **用户指定**
   for a verified user designation. Select the active filter a second time
   or use **清空** to see the full sample. The register and sample cover
   different sets of paths. Keep their pending totals separate.

The designation appears only on the active, validated local index while
the matching follow-up is available online. Its exact path, register ID,
evidence reference and destination topic must agree. The historical label
remains visible in the expanded evidence. Sibling paths never inherit the
choice. Offline archives and remote previews show the original sample.
A register question stays open until that register is revised.

**重新扫描** uses depth 4 and up to 200 hits. For nested work, expand
**系统环境与扫描范围** and select **扩展扫描** for depth 6 and up to 500 hits.
The expanded scan replaces the current view. Reopening the panel requests
the default scan. Neither action changes the register or any submission.
Check the roots, exclusions, depth and truncation flag before reporting a gap.
Hidden, linked and excluded directories are skipped during traversal.

## Leave and resume a review

Opening the panel from a conversation first flushes the active workspace.
If saving fails or the draft changes while saving, stay in the conversation.
Close the panel or press Escape to return to the original chat when its
profile, server identity and conversation still match. Selecting another
chat explicitly cancels that return.

When the live inventory is unavailable, **本机已批准快照** can display
the locally approved index for a verified server binding. Check its sample
time before using paths or change flags. The archive opens read-only.
Use **复核记录** for review history. If the binding or snapshot fails
validation, reconnect and check the server identity before retrying.

## Check the environment and training activity

- In a topic, open **核对环境与依据**. In a directory, open **环境档案**.
  Search by a linked environment name in register, evidence or scan results.
  A project link requires an explicit registration reference consistent with
  the topic. Shared rows and parent paths alone cannot establish that link.
- **安装与约定** shows caretaker evidence. The service probes report the
  Python, Node and CUDA tools visible to that service. **当前运行** needs
  a project-bound process, interpreter or container record. **上次成功**
  needs a successful run, code revision and dependency snapshot. Until those
  records exist, version comparisons remain unverified. No Conda, virtual
  environment, CUDA runtime or driver changes are applied.
- The environment-file search reports metadata for matching YAML names,
  including the `necessary` and `nessary` prefixes. It never reads the matched
  files' contents. Directory visits, depth limits and access errors describe
  this separate walk. Overlapping roots can increase the visit count.
- In **硬件监控**, select **刷新状态** for a new sample without scanning
  directories. Expand **查看进程与显卡详情** to inspect the process sample
  and per-card readings. The server limits the process list to 64 entries.
  A low reading, suspected training or a blocked process warrants another
  observation. Missing GPU telemetry leaves training status unknown. A driver
  warning does not establish that a training job stopped.
- When NVIDIA readings are absent and AMD SMI is available, the development
  server can read card-wide GFX activity, VRAM, hotspot temperature and power
  using the existing hardware route. An explicit NVML mismatch remains visible.
  WSL samples can include host activity. AMD process attribution is unavailable
  in this path, so a low reading cannot establish that the card is free.

On supported Linux servers, take a second sample a few seconds later.
The optional [process counters](../server/management_activity.py) work
independently of the vendor utility. The client compares samples from the
same server and kernel boot with increasing timestamps, matching PID and
process start time. CPU ticks and storage bytes are cumulative counters.
Unreadable fields, partial coverage and counter resets limit comparisons.
Reopening the panel starts a new comparison.

In the expanded table, **GPU 占用** includes reported GPU processes and
observed device handles. **计数增长** shows increases in CPU time or storage
traffic. **需关注** groups stopped, blocked or defunct processes. **全部**
restores the sample. These filters run locally. A graphical application can
hold a device handle. Check the relevant experiment logs before drawing
conclusions about training. No process controls or background polling are
added.

## Read a caretaker's delivery

**管家工作台** reads three listed documents when a configured machine is
online. The index identifies the machine and caretaker. The current state
and handoff provide short excerpts for **现状** and **下一步**. Expand the
summary to read the pending checks, scope and source timestamp. Open
**现状原文**, **计划原文** or **交接原文** to see the complete listed files.
The **隔离检查** and **直接依赖** shortcuts identify the corresponding
static checks when supplied by the caretaker. They cannot establish that
the project runs or a training job succeeded. If multiple files share the
same name, the shortcut keeps the relative path to distinguish revisions.
Evidence shortcuts resolve only to exact relative paths in this machine's
listing. Refresh the submission after a file changes. Metadata checks detect
stale listings but do not authenticate a document's claims. Consult the
local review ledger for the effective project index.

Use **刷新管家提交** to refresh the available records. Under **返工记录**,
select the task and follow **查看上轮任务** where the previous task matches.
A completion receipt records execution. Verify coverage, conflicts and
uncertainties against the source scan before accepting a classification.
**重扫对账** compares matching paths, project markers, branches and change
flags. A missing hit alone cannot establish deletion. A separate exercise
receipt describes a synthetic recovery test only.

**管家成果与交接** opens the machine's listed text artifacts, bounded to
256 KiB per preview. A truncated or mismatched record cannot establish a
verified result. If a submission is absent or fails validation, use the
available scan and request a corrected delivery. The machine's caretaker
owns the inventory, classification, environment investigation and proposed
corrections. The reviewer checks the evidence independently. Returning a
revision records a decision locally. It sends no task to a remote worker.

In **环境与整理**, a verified follow-up can identify a primary environment,
a retirement proposal and one user-directed project association. The reader
checks machine and caretaker identity, source session, parent responses,
sample digest, project rows and the individual source path. Only a matching
follow-up replaces the earlier questions. The approved index and launch
scripts remain unchanged.

For a separately authorized static check, the supervisor can supply a
bounded list of entry files on an isolated read-only mount to the
[reference reader](../server/management_env_references.py). An optional
[line check](../server/management_env_line_check.py) compares literal paths
against preapproved row IDs. It returns categories for requested lines and
rejects count drift. Both helpers require trusted inputs and independent
receipt validation. They do not execute project code, resolve shell variables
or prove a runtime selection. The optional
[base comparison](../server/management_env_base_check.py) checks for
structural changes on the approved lines and compares literal references
under a hypothetical base directory. It uses lstat on one direct entry,
without following links. Actual working directories and runtime use remain
unknown. All three helpers are offline and expose no HTTP route.

Follow the [Agent memory contract](AGENT_MEMORY_SYSTEM.md) at handoff. Keep
the index, verified state, active plan and short resume packet separate from
append-only history. Preserve conflicting observations with dates and evidence.

## Check a machine on Android

Select an existing server in the chat sidebar. After the connection is
verified, open **机器管理** (**Machine** in English) near Settings.

| Tab | What to check |
| --- | --- |
| **项目目录** / **Projects** | Search the default scan by name, path, type, category, branch or marker. Select **有改动** and expand a row to see its path, branch and markers. Check the truncation warning and sample time. |
| **管家进展** | Inspect the selected machine’s listed handoff documents on demand. A refresh discards the open document. |
| **硬件与进程** / **Hardware** | Check memory, one-minute load, GPU usage, VRAM, temperature and process samples. Refresh before interpreting an anomaly. |

Opening the panel requests the two snapshots independently. Refresh updates
only the selected tab. Switching profiles clears the view and cancels pending
reads. Reopen it on the new server. This Android view has no review actions,
extended scan, desktop favorites or process controls.

For a sign-in error, reconnect the selected profile. A permission error
requires an authorized native connection. An unavailable endpoint may require
a server update. The other tab can remain usable. Physical-device acceptance,
including compatibility with Android runtimes on other operating systems,
remains open.

## Review an existing private index from the CLI

Run the following from the repository root on the reviewer's POSIX machine.
Use a private, owner-only directory outside caretaker access. The CLI expects
an existing journal bound to the selected machine and caretaker. It does not
initialize a store, import a remote delivery, scan project paths or expose a
network listener. Set the three shell variables to the existing binding.
The following Bash commands only inspect the index.

```bash
starwharf_review() {
  python3.11 -B -m server.management_reviewer \
    --store "${REVIEW_STORE:?Absolute private review directory required}" \
    --host "${REVIEW_HOST:?Machine ID required}" \
    --caretaker "${REVIEW_CARETAKER:?Caretaker ID required}" "$@"
}
starwharf_review status
```

- `head` identifies the latest journal revision. It can be a returned draft.
  `active` identifies the effective index. `pending` identifies a draft
  awaiting a decision. A missing value appears as `null`.
- If `pending` is present, run `starwharf_review pending`, then
  `starwharf_review diff --summary` and `starwharf_review diff`. The default
  comparison uses the active index, then the parent draft, then an empty
  index. It compares stable machine-and-path IDs and lists changed evidence
  sections separately. A summary can still contain private identifiers.
- Use `starwharf_review show --revision "$REVISION"` for a historical
  snapshot or `starwharf_review diff --base "$BASE" --revision "$REVISION"`
  for an explicit comparison. Supply a complete local `review_` ID with 32
  lowercase hexadecimal digits. A caretaker's version label is a separate ID.

Each command below writes one decision immediately. Choose only the action
justified by the reviewed evidence. Use exact IDs from a fresh `status` and a
nonempty, non-sensitive reason. Recheck `status` after each decision. If the
journal changed, inspect it again before proceeding.

| Condition | Command template | Effect |
| --- | --- | --- |
| A pending draft needs correction | `starwharf_review return --revision "$PENDING" --reason "$REASON"` | Retains the active version and records the reason. |
| Independent review of the pending draft is complete | `starwharf_review approve --revision "$PENDING" --reason "$REASON"` | Activates this index revision. |
| No pending draft and `rollback_target` is present | `starwharf_review rollback --head "$HEAD" --target "$ROLLBACK_TARGET" --reason "$REASON"` | Appends a recovery revision for the immediately preceding effective approval. |
| No pending draft and `can_withdraw` is true | `starwharf_review withdraw --head "$HEAD" --active "$ACTIVE" --reason "$REASON"` | Withdraws the first effective approval in the current chain. The active index becomes empty. |

Recovery proceeds one approval at a time. Withdrawal leaves an empty snapshot,
history and original submissions available for inspection. The journal then
uses format 2 to prevent older readers from exposing a withdrawn index.
A new submission must reference the latest head and pass review again.
Explicit user corrections retain precedence when the same path returns.
None of these decisions grants operating permissions or undoes filesystem work.

## Privacy and implementation boundaries

- The existing native admin checks protect the management inventory, scan,
  project, manager, artifact and hardware routes under `/api/management/`.
  The POST scan uses the same read-only inventory builder as the GET route.
  Paths, branches, hostnames, process names, evidence and copied text can
  reveal private work. Keep journals, screenshots and CLI output private.
  Exclude credentials, transcripts and provider reasoning from handoffs and
  decision reasons. Review raw artifacts before sharing any excerpts.
- Desktop reuses AgentsDock server profiles, management IPC, scoped preferences,
  React controls and Zod validation. Android reuses the native
  `AgentServerClient`, sidebar, theme and React Native lists. In a desktop
  preview marked for read-only connections, manage server addresses and
  credentials in the regular client.
- [Reconciliation](../server/management_reconciliation.py) validates supplied
  snapshots, row ranges, references and bounded corrections. The trusted
  caller verifies task and receipt provenance. The [review store](../server/management_review_store.py)
  reuses the review ledger and private file helpers from `execution_install.py`
  for locked decisions, immutable snapshots and atomic journal updates.
- [Dispatch tests](../server/tests/test_management_dispatch.py) use synthetic
  machine samples and disposable SQLite. The local model reuses AgentsDock
  job projections and mailbox transaction checks. It checks job revisions,
  dependencies, available memory, evidence freshness and single-card GPU
  capacity where required. A recommendation reserves nothing. An admission
  receipt cannot confirm execution. Expired leases require reconciliation
  without automatic replay. There is no live worker or scheduler integration.
- The [file rehearsal](../server/test_support/management_rehearsal.py) accepts
  only its own temporary synthetic files. It reuses private snapshots and
  adapts the server's exclusive rename operation. Organize and restore each
  require a separate preview and simulated confirmation. A partial failure
  stops the plan. Recovery checks backups and reverses completed moves only.
  Production migration, crash recovery and real operator approval remain
  unverified.

For acceptance, follow the [app operations guide](APP_DEV_OPERATIONS.md).
Record each tested build, client, server capability and simulated boundary
privately. Verify profile isolation, missing telemetry, narrow layouts and
reopening the panel in the actual client before claiming a release is ready.
