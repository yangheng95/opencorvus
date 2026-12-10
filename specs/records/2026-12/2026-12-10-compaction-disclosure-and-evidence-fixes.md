# 压缩交接上下文折叠、证据读取边界提示与并发构建比较去重修复

## Recall

- **用户原始要求与确认决策**：
  1. 用户查看实时任务界面（`http://127.0.0.1:14964/ui/`）并追问：“还有那些缺陷要修复？例如交接上下文不应该显示给用户？而且这个游戏似乎没有做完”。
  2. 经明确选择，用户指示：**先专注修完本次暴露的 OpenCorvus 平台缺陷并推送，游戏上线延后**。
- **验收指标**：
  1. **压缩交接上下文默认折叠披露（UI 展示层）**：`author === "compaction"` 且 `role === "assistant"` 的压缩交接摘要消息保留真实持久化与按需展开查看能力（不隐藏消息、不建双路消息），但在 Overlay（桌面与网页工作台前端）主对话流与子会话面板中默认折叠为单行本地化披露条（中文「压缩交接上下文」/ 英文 `Compaction handoff`），点击可展开查看完整原文与证据读取调用；不影响 `conversationMessageDisplayStage` 既有通道归属。
  2. **`ReadCompactionEvidence` 定位器边界提示与自纠错诊断（Engine 层）**：保留现有 `CompactionEvidenceReadError` 名称与 `COMPACTION_EVIDENCE_INVALID` / `COMPACTION_EVIDENCE_STALE` 错误码契约，明确约束仅对当前会话转录/目录中实际出现的 `compaction_evidence_reference` 与 `compaction_catalog_reference` 定位器调用，且误传 `msg_*` 至 `part_id`、对无 `<assistant-diagnostics>` 消息调用 `field="diagnostics"` 或读取跨会话子 worker `part_id` 时返回指向明确的诊断说明。
  3. **并发 `build_host_observation` 相同提交区间去重（Overlay 变更聚合层）**：当多个并发构建会话在 `current_project` 模式下产出**完全相同提交区间（`taskID` + `diffBaseRef` + `diffHeadRef` + `commitRef` + `publishedCommitRef`）且文件差异内容完全一致**的 `build_host_observation` 产物时，在 `immutableBuildChangeGroups` 中合并为一条记录并保留全部产物 `receipts` 溯源，消除 `File changes` 卡片中同一文件与同一构建比较的重复行及由此引发的误判 `overlapping` 行数未知；同时保留不同提交区间或不同差异内容的独立记录不变。
  4. **验证与交付**：
     - `@opencorvus-ai/transport-protocol`、`packages/overlay`（非 UI 纯逻辑单测）与 `packages/opencorvus` 正向契约测试全部通过；
     - `bunx turbo run typecheck` 通过；
     - 在独立端口启动隔离 OpenCorvus 服务（绝不干扰用户正在查看的 `14964` 进程），用可见 Google Chrome 实拍复核修复前/后真实任务对话界面与 `File changes` 卡片，人工视觉确认无溢出、双语完整、折叠与展开正常；
     - 严格保留工作区无关改动（`packages/opencorvus/src/session/loop.ts`、`tool.ts`、`truncation.ts`、`script/video/`、`specs/artifacts/` 等），仅精确提交本任务文件并全钩子 push。

---

## 一、问题深度与影响面分析

### 1.1 压缩交接上下文在主对话流全量铺开

- **可观察现象**：在长程多专家任务（如 `Deliver Obsidian Bastion playable game`，`ses_-zUMc6dO6zzApK9sxsGi`）中，每次上下文压缩产出的 6,800–8,000 字符内部交接摘要（`"**OBSIDIAN BASTION is ready for a candidate rebuild..."**`）直接像普通助手回复一样全量摊开在主对话流中；连续压缩 6 次刷出近 5 万字内部续跑上下文，淹没真实任务进展。
- **直接触发点与控制流根因**：
  - `packages/opencorvus/src/session/compaction.ts` 将压缩助手消息写为 `role: "assistant", author: "compaction", agent: "compaction"`。
  - `packages/transport-protocol/src/index.ts` 的 `isDelegatedContextMessage(origin)` 仅匹配 `origin.role === "user" && origin.channel !== "main" && author !== "user" && author !== "goal-controller"`。
  - `packages/overlay/src/services/tree-writer.ts`（5 处投影入口）与 `packages/overlay/src/services/subagent-conversation.ts` 仅依赖 `isDelegatedContextMessage(origin)` 生成 `collapsedContextMessageIDs`，导致 `author === "compaction"` 的助手交接消息完全绕过 `<DelegatedContextDisclosure>`（`packages/overlay/src/components/CardParts.tsx`）。
- **设计方案**：
  - 在 `packages/transport-protocol/src/index.ts` 中新增两个单一事实来源谓词：
    - `isCompactionContextMessage(origin)`：当 `origin.role === "assistant" && author === "compaction"` 时返回 `true`（缺失 `author` 仍按契约抛错）。
    - `isCollapsedContextMessage(origin)`：`isDelegatedContextMessage(origin) || isCompactionContextMessage(origin)`。
  - 保持 `isDelegatedContextMessage` 与 `conversationMessageDisplayStage` 既有语义零回归。
  - `packages/overlay/src/store/card-tree.ts` 在 `CardNode` 上与 `collapsedContextMessageIDs` 并列增加 `compactionContextMessageIDs?: string[]`。
  - `packages/overlay/src/services/tree-writer.ts` 与 `packages/overlay/src/services/subagent-conversation.ts` 使用 `isCollapsedContextMessage` 维护 `collapsedContextMessageIDs`，使用 `isCompactionContextMessage` 维护 `compactionContextMessageIDs`。
  - `packages/overlay/src/components/CardParts.tsx` 与 `DelegatedContextDisclosure.tsx` 新增 `kind: "compaction"`，绑定 `en-US.json`（`"Compaction handoff"`）与 `zh-CN.json`（`"压缩交接上下文"`）双语标签，所有 4 个 `<CardParts>` 调用点（`Card.tsx` ×1、`ChatBubble.tsx` ×3）统一透传 `compactionContextMessageIDs`。

### 1.2 `ReadCompactionEvidence` 52% 失败率（12 / 23 次调用踩空）

- **可观察现象**：在真实任务库 `opencorvus.db` 的 23 次 `ReadCompactionEvidence` 调用中，12 次失败：
  - 7 次传入了编排器输出中引用的**子 worker 会话 `part_id`**（分属 `ses_hlN...`、`ses_hkB...`、`ses_hvJ...`、`ses_hjq...`）；
  - 3 次对不含 `<assistant-diagnostics>` 的普通用户/助手消息调用了 `field="diagnostics"`；
  - 2 次把 `msg_*` 当作 `part_id` 传入，或把普通消息 ID 当作 `field="catalog"` 的 helper message ID。
- **根因**：
  - `packages/opencorvus/src/session/compaction-evidence-reader.ts` 的工具描述与 `packages/opencorvus/src/session/compaction.ts` 的提示词未显式强调“仅调用当前转录或目录中明确给出的 `compaction_evidence_reference` / `compaction_catalog_reference` 定位器，禁止跨会话探测子 worker `part_id`，禁止对无 `<assistant-diagnostics>` 引用的消息调用 `field=diagnostics`”。
  - 错误提示在误传 `msg_*` 到 `part_id` 或读取跨会话 `part_id` 时仅返回笼统的 `"Part ... is not readable"`，缺少指向性纠错信息。
- **设计方案**：
  - 更新 `CompactionEvidenceReader.create` 工具描述与 `SessionCompaction.buildPrompt` 提示文案，精确说明定位器来源与跨会话/诊断边界。
  - 在 `CompactionEvidenceReader` 保持 `name = "CompactionEvidenceReadError"` 与 `code = "COMPACTION_EVIDENCE_INVALID"` 完全不变的前提下，细化错误消息以区分“把 bound `message_id` 误传入 `part_id`”“消息无 `<assistant-diagnostics>`”“跨会话/未绑定 `part_id`”。

### 1.3 并发 `build_host_observation` 相同提交区间重复展示

- **可观察现象**：真实任务库中 10 条 `build_host_observation` 产物包含 4 条完全相同的 `47dff34a..9b592e63`（每条 20 个 diff → 80 行）和 2 条完全相同的 `9b592e63..bd2e6227`（每条 15 个 diff，含 `dist/bastion.svg`、`dist/index.html` → 30 行），导致 `File changes · 143 records` 卡片重复出现相同文件行，并触发 `summarizeFileChanges` 的 `overlapping` 判定而退化为 `Lines unknown`。
- **根因**：`packages/overlay/src/services/diff.ts` 的 `immutableBuildChangeGroups` 直接按每个 `artifact.id` 逐条映射，未对完全相同的不可变 Git 提交区间 + 字节一致文件差异表做合并去重。
- **设计方案**：
  - 在 `packages/overlay/src/services/diff.ts` 的 `immutableBuildChangeGroups` 中，仅当两条 `build_host_observation` 满足以下全部条件时合并为同一 `ChangeGroup` 并合入所有 `receipts`：
    1. 均具备非空 `diffBaseRef` 与 `diffHeadRef`；
    2. `taskID`、`diffBaseRef`、`diffHeadRef`、`commitRef`、`publishedCommitRef` 全部相等；
    3. 规范化后的 `changes`（`file`、`status`、`isText`、`beforeObject`、`afterObject`、`additions`、`deletions`）逐项完全一致。
  - 凡提交区间不同或差异内容有任意不同，均保持独立 `ChangeGroup`（完全兼容 `diff-change-group-identity.test.ts` 与 `recorded-tool-comparison.test.ts`）。
  - 在 `packages/overlay/src/utils/file-change-summary.ts` 的 `changeGroupLabel` 中，对 `immutable_build_interval` 附带短提交标识（如 `diffHeadRef.slice(0, 7)`）以便区分同一 agent 的不同构建检查点。

---

## 二、验证计划

1. 正向单元测试（非 UI）：
   - `packages/transport-protocol/test/contract.test.ts`：覆盖 `isCompactionContextMessage` 与 `isCollapsedContextMessage`（含缺失 `author` 错误契约）。
   - `packages/overlay/test/diff-change-group-identity.test.ts`：覆盖相同 Git 区间且差异完全一致的并发 `build_host_observation` 合并去重与 `receipts` 保留，以及不同区间/不同差异保持独立。
   - `packages/opencorvus/test/compaction-evidence.test.ts` & `compaction-message-diagnostics.test.ts`：验证细化后的 `CompactionEvidenceReadError` 契约与现有测试全部通过。
2. 类型检查：`bunx turbo run typecheck`。
3. 可见 Google Chrome 实拍视觉复核：基于真实 `obsidian-bastion` 任务 DB 副本启动独立端口（`14968`）新构建服务，分别在中/英文界面打开 `Deliver Obsidian Bastion playable game`，人工视觉查验：
   - 压缩交接消息默认折叠为单行「压缩交接上下文 / Compaction handoff」，点击可展开完整内容；
   - 底部 `File changes` 卡片消除 `dist/bastion.svg` 等重复行且记录数显著收敛（`143` → `68`）。
