# Memory Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete Cairn memory per M10: correctable entries, auto-extract (propose by default), hybrid CJK retrieval, core+recall injection (~6 KB), eval gates, inspector provenance—without changing ADR-0019 scope model.

**Architecture:** Three isolated scopes; all extract/update/retrieve/rank/inject inside layers. SQLite `memory_entries` + FTS5 (CJK trigram) + optional local embeddings; `MemoryService` orchestrates; tools via `memory-tools.ts` + `host.memory.*`. See canonical design.

**Tech Stack:** TypeScript, SQLite FTS5, Electron main/renderer, Vitest, Playwright e2e, i18n zh/en, auxiliary model for extract (DeepSeek V4.1 Flash in live eval).

**Spec:** [docs/superpowers/specs/2026-12-06-memory-completion-design.md](../specs/2026-12-06-memory-completion-design.md)  
**Canonical:** [docs/design/memory-completion.md](../../design/memory-completion.md)  
**Milestone:** [docs/plan/m10.md](../../plan/m10.md) · **ADR:** [0062](../../adr/0062-memory-retrieval-and-extraction.md)

## Global Constraints

- Do not flatten scopes; no Mem0/Zep/graph/cloud sync/chat-log-as-memory.
- Default write `propose`; `agentAutoMemory` default off; unattended cannot propose without user.
- Do not auto-edit `AGENTS.md` or Skills; optional “suggest project doc” only in M10-04.
- Do not bump package version; do not change auto-fix, sandbox, or Cairn-dev `permissionMode=ask` defaults.
- New memory UI: design approval required before visual implementation (`tokens.css` only).
- Implementation PR: run full test batch first, then once `typecheck` / `lint` / `format:check` / `coverage` (branch ≥ 95%).
- Prefer cloud agent for implementation; DCO Signed-off-by on every commit.

## File map

| File | Role |
|------|------|
| `packages/protocol/src/memory.ts` | Entry fields, tool payloads, events if needed |
| `packages/storage/src/memory-entries.ts`, `sqlite/migrations/0018-memory-entries.ts` | Baseline table |
| `packages/storage/src/sqlite/migrations/00xx-memory-completion.ts` | importance, pin, FTS5, optional embedding blob |
| `packages/core/src/memory-tools.ts` | `remember`, `forget`, `update_memory`, `recall` |
| `packages/core/src/memory-context.ts` | Ranked core/recall, `MEMORY_CONTEXT_MAX_BYTES` → ~6 KB |
| `packages/core/src/agents.ts` | `BUILTIN_CODER` scopes include `global` |
| `packages/core/src/system-prompt.ts` | Memory section wiring |
| `apps/desktop/src/main/services/memory-service.ts` | CRUD, extract, search, inject snapshot for inspector |
| `apps/desktop/src/agent-host/*` | `host.memory` handlers |
| `apps/desktop/src/renderer/settings/MemorySettings.tsx` | create, pin, toggles |
| `apps/desktop/src/renderer/MemoryPanel.tsx` | session panel pin/delete |
| `apps/desktop/src/renderer/MemoryProposalCard.tsx` | max 3, merge duplicates |
| Run inspector components | show memories used this turn |
| `apps/desktop/e2e/memory.spec.ts` | extend flows |
| `docs/design/memory-completion.md`, ADR-0062, `plan/m10.md`, Runtime §22 | doc sync in M10-04 |

---

## Phase 1 — M10-01 可纠正、可钉选、排序

### Task 1.1: Protocol + migration

**Files:**
- Modify: `packages/protocol/src/memory.ts`
- Create: `packages/storage/src/sqlite/migrations/00xx-memory-completion.ts`
- Modify: `packages/storage/src/memory-entries.ts`, `sqlite/migrations/index.ts`
- Test: `packages/storage/src/memory.test.ts`

- [x] **Step 1:** Extend row type: `importance`, `pinned`, `useCount`, `lastUsedAt`, `supersededBy`, `source` (defaults for backfill).
- [x] **Step 2:** Migration adds columns + indexes; `supersededBy` FK nullable.
- [x] **Step 3:** Register migration in index; store contract tests green.

### Task 1.2: `forget` / `update_memory` tools

**Files:**
- Modify: `packages/core/src/memory-tools.ts`
- Test: `packages/core/src/memory-tools.test.ts`

- [x] **Step 1:** Define Zod schemas; `forget` by `memoryId`; `update_memory` with new content and/or supersede semantics.
- [x] **Step 2:** Permission category align with `remember` (read vs write paths).
- [x] **Step 3:** Tests: policy `never` rejects; supersede links old → new id.

### Task 1.3: MemoryService CRUD + `memory.create`

**Files:**
- Modify: `apps/desktop/src/main/services/memory-service.ts`
- Test: `apps/desktop/src/main/services/memory-service.test.ts`

- [x] **Step 1:** `create` for UI/user origin; pin toggle; enforce scope/project/session isolation.
- [x] **Step 2:** `forget` / `update` publish existing events (`memory.deleted`, update event or supersede + new `memory.accepted`).
- [x] **Step 3:** Query `list`/`listAll` exclude superseded from active inject set.

### Task 1.4: Ranked `buildMemoryContext`

**Files:**
- Modify: `packages/core/src/memory-context.ts`
- Test: `packages/core/src/memory-context.test.ts`

- [x] **Step 1:** Replace pure `updatedAt` drop order with score: pinned > importance > useCount > lastUsedAt > updatedAt.
- [x] **Step 2:** Set `MEMORY_CONTEXT_MAX_BYTES = 6 * 1024`; reserve pinned before dropping.
- [x] **Step 3:** Tests: pin survives truncation; superseded entries omitted when wired through options.

### Task 1.5: Renderer create + pin

**Files:**
- Modify: `MemorySettings.tsx`, `MemoryPanel.tsx`, IPC contracts, i18n
- Test: `MemorySettings.test.tsx`, `MemoryPanel.test.tsx`

- [x] **Step 1:** Wire `memory.create` / pin API from renderer-gateway.
- [x] **Step 2:** UI actions (minimal—full visual polish gated on design approval).
- [x] **Step 3:** Component tests for create and pin.

### Task 1.6: Phase 1 acceptance

- [ ] Live: `remember` → user `update_memory` or reject old → old content not in next turn prompt snapshot.
- [ ] **Commit:** `feat(memory): M10-01 corrective entries and ranked context`

---

## Phase 2 — M10-02 自动形成（默认提议）

**Scope:** Post-turn extractor on root interactive success; optional post-compaction pass; filters; ≤3 proposals; settings toggles.

**Files (primary):** `memory-service.ts` (scheduler hook from session-manager / host after `turn.completed`), new `packages/core/src/memory-extract.ts` (pure prompt + parse), `MemoryProposalCard.tsx`, settings schema, ADR-0027 hook in compaction completion.

**Acceptance:**
- [x] Conventions proposed without user saying 记住; secrets never stored (unit fixtures).
- [x] `generateFromChat` default on; `allowSensitiveMemory` default off.
- [x] Live Chinese multi-turn with DeepSeek V4.1 Flash.
- [x] Unattended/scheduled: propose rejected unless full auto enabled. (Post-compaction pass remains optional and is not wired yet.)

---

## Phase 3 — M10-03 混合检索与核心/按需

**Scope:** FTS5 virtual table with CJK tokenizer; optional embedding write/read local only; per-turn query from user message; `recall` tool; split core (~2 KB) vs recall (~2–4 KB) in `buildMemoryContext`.

**Files (primary):** migration FTS, `memory-service.ts` search, `memory-context.ts` layering, provider embedding adapter reuse from model settings.

**Acceptance:**
- [x] ≥100 mixed zh/en fixture corpus: top-5 ≥0.90 vs FIFO baseline.
- [x] Offline/no embedding: Chinese queries still pass fixture suite.
- [x] Cross-project leak tests = 0. (Embedding is an optional path and is not wired yet.)

---

## Phase 4 — M10-04 巩固、评价与可溯源

**Scope:** Idle duplicate merge + decay; `packages/core` eval package + CI job; run inspector “memories this turn”; optional AGENTS.md suggestion (no write); update ADR-0019 implementation bullet + Runtime §22 implemented markers; **UI design sign-off** before polish.

**Acceptance:**
- [x] All eval gates including poisoning; stale-after-correction = 0.
- [x] Branch coverage ≥ 95% on touched packages.
- [x] Docs synced. (The optional AGENTS.md suggestion is implemented as copy-only; visual polish still waits for design review.)

---

## Doc-only PR (this change set)

- [x] `docs/design/memory-completion.md`
- [x] `docs/adr/0062-memory-retrieval-and-extraction.md`
- [x] `docs/plan/m10.md`
- [x] superpowers spec + plan
- [x] ADR README + ADR-0019 pointer + Runtime §22 后续 + architecture light pointers
