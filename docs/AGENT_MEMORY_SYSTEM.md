# AgentsDock Agent Memory System

This document defines the durable memory contract for the machine manager and
for every managed Agent. Chat history remains useful for conversation, while
the repository and the machine memory directory hold the facts required to
resume work after a context compaction, process restart, or Agent replacement.

## Design goals

- A new Agent can resume from files without reading the entire chat history.
- Each document has one ownership area and a stable format.
- Current state is easy to inspect, while historical changes remain append-only.
- Facts, decisions, assumptions, and evidence are visibly different.
- Secrets, access tokens, private chat transcripts, and raw provider reasoning
  never enter the durable memory documents.
- A compaction boundary produces a small handoff packet before the Agent moves
  on.

## Memory layers

Each managed machine gets a memory root. The exact location is controlled by
the machine manager and is outside project source trees by default.

```text
<machine-memory>/
  00-index.md
  01-current-state.md
  02-active-plan.md
  03-handoff.md
  history/
    2026-12-31.md
  projects/
    <project-id>/
      current-state.md
      decisions.md
      history/
  agents/
    <agent-id>/
      role.md
      current-state.md
      handoff.md
      history/
  evidence/
    scans/
    tests/
```

The first four files are deliberately small and are read on every resume.
`history/` is an append-only ledger. Project and Agent subdirectories own
details that should not be copied into the machine summary.

## File ownership

### `00-index.md`

Contains the memory schema version, links to the active plan, the current
phase, and the single next action. It is an index, not a diary.

### `01-current-state.md`

Contains verified facts about the machine, projects, services, and Agent
registration. Every fact has a source and a verification time. Unknown values
stay `unknown` instead of being guessed.

### `02-active-plan.md`

Contains the current phase, acceptance criteria, bounded task list, blockers,
and the mutation policy. Completed work moves to the history ledger with a
commit or evidence reference.

### `03-handoff.md`

Contains the compact resume packet. It is rewritten only at a phase boundary,
before context compaction, or before a long-running Agent yields. It should be
short enough to fit in a small context budget.

Required headings are `Goal`, `Verified facts`, `Decisions`, `Next action`,
`Open questions`, `Blockers`, and `Evidence`.

### `history/YYYY-MM-DD.md`

Contains timestamped append-only events. Each entry records the actor, action,
result, and evidence reference. It does not duplicate the whole current state.

## Fact and evidence rules

Use these labels in all durable memory files.

| Label | Meaning |
| --- | --- |
| `verified` | Observed through a command, API response, test, or reviewed file. |
| `decision` | An explicit product or operator choice. |
| `assumption` | A temporary working belief that still needs confirmation. |
| `unknown` | No reliable evidence is available yet. |
| `blocked` | Work cannot proceed until a stated dependency changes. |

Every `verified` item records a source such as a path, endpoint, command name,
test name, or commit. Values that conflict are kept as two dated observations
until a reconciliation step resolves them.

## Compaction and resume protocol

Before a context compaction, the Agent performs the following sequence.

1. Finish or safely stop the current command.
2. Update `01-current-state.md` with newly verified facts only.
3. Update `02-active-plan.md` so the next action is executable by another Agent.
4. Rewrite `03-handoff.md` with the smallest complete resume packet.
5. Append one event to the daily history ledger.
6. Record evidence paths and the source commit when code changed.

After a restart or compaction, a new Agent reads files in this order.

1. `00-index.md`
2. `03-handoff.md`
3. `02-active-plan.md`
4. `01-current-state.md`
5. The most recent relevant history entry
6. Project or Agent detail files only when the next action needs them

The Agent must not reconstruct durable state by rereading an entire chat. Chat
is a source for clarification, not the canonical task ledger.

## Promotion policy

New information first enters the handoff or a history entry as an observation.
It is promoted to current state only after the Agent records evidence. A
failed command is also recorded because it explains why a later Agent should
choose a different path.

## Management safety

The manager keeps discovery, planning, and mutation separate.

- Inventory and health checks are read-only.
- A proposed change has a dry-run result before mutation.
- Mutations carry an approval record, a pre-change snapshot, and a rollback
  reference.
- Destructive actions require a fresh confirmation and a current snapshot.
- The manager never stores credentials or full provider transcripts in memory.

## Phase 1 implementation boundary

The first implementation exposes a read-only machine and project inventory API
and advertises it through `machine_management_v1`. It reports project markers,
Git branch/dirty state, common runtime versions, and the presence of
`necessaryv2.yaml` without reading that file's contents. The manager Agent is
reported as `planned` until its registration and permission model are added in
a later phase.
