# 长程多专家科研工程旗舰案例（v1→v2 终态重开）实跑与官网升级方案

## Recall

- **用户原始要求（2026-12-08）**：
  - 指出上一轮三个轻量案例虽界面干净，但难以凸显 OpenCorvus 区别于普通单 Agent 工具的长程复杂价值；要求制作一个真正能体现 OpenCorvus 护城河的复杂长期任务。
  - 用户已选定方案：
    - **A1**：**候选 C · 科研与实证工程组合**（多策略实证研究 + 多随机种子实验 + 独立 Fact-Checker 逐数核验 + 论文级报告与交互证据站）。
    - **A2**：**完整两阶段闭环**（v1 全流程交付 + 向终态 Mission 追加真实 v2 变更需求并演示无损演进）。
- **专家团选型与架构依据**：
  - 使用 OpenCorvus 内置 `builtin/research-studio`（含 `research-studio-planner`、`research-studio-researcher`、`research-studio-analyst`、`research-studio-fact-checker`、`research-studio-writer` 及 `orchestrator`），原生契约完整支持：研究章程 → 原件审计 → 可执行实验与统计分析 → 独立 Fact-Checker 逐数裁决（`supported` / `corrected` / `unresolved`）→ 单一结构化报告模型派生独立交互式 HTML 主报告 + Markdown 归档 + `document@1` 会话文档 + 真实 `browser_preview_capture` 视觉验收与编排器二次独立复图验收。
  - 模型：`openai/gpt-6.1-sol`（通过隔离运行环境同时绑定 `auth.json` 与 `models.json` 并通过三步预检；拍摄后立即删除临时 `auth.json`）。
- **硬约束**：
  - 100% 真实运行、真实数据、真实统计检验、真实 Fact-Check 核查与真实视觉审查，绝不伪造任何实验结果、图表或终态重开记录。
  - 官网、案例页与双语 README 严格区分可控离线基准事实与线上实时大语言模型（Large Language Model，LLM）评测边界，如实披露实验协议、耗时、局限与版本演进记录。
  - 保留工作区无关改动，仅精确提交本任务文件（`git commit --only` / 精确索引暂存），经完整钩子推送至 `origin/main`。

## 一、旗舰研究课题设计：`context-compaction-study`

- **研究主题**：*Empirical Evaluation of Context Compaction Strategies for Long-Horizon Multi-Turn Agent Trajectories*（长程多轮 Agent 轨迹的上下文压缩策略实证研究）。
- **为什么高度契合 OpenCorvus 定位**：直击长程 Agent 最核心的“上下文腐化（Context Rot）与关键约束遗忘”问题，既是 AI 工程与科研社区高度关注的一线课题，又能在本机 100% 可复现运行。
- **隔离基准仓库结构**（`scratch/long-horizon-mission/context-compaction-study`）：
  - `methodology-brief.md`：完整实验协议、5 组随机种子（`42, 137, 256, 512, 1024`）、3 档上下文长度（`20 / 60 / 150` 轮）、3 档 Token 预算（`2,000 / 4,000 / 8,000`）、4 类任务原型（`code-debug`、`financial-audit`、`multi-step-plan`、`api-migration`）、Bootstrap 95% 置信区间（`B = 2,000`）与 Holm-Bonferroni 校正 Wilcoxon 符号秩检验要求。
  - `corpus/trajectories.jsonl`：确定性生成的 **240 条结构化多轮 Agent 轨迹**（每条轨迹含初始目标、工具输出中的隐藏事实、数值约束、后期覆盖修正事件以及跨步依赖链，共覆盖 >18,000 个真实回合事件）。
  - `harness/evaluator.mjs`：规范化评测器与 `sliding-window` 基线策略，计算 5 项核心指标（关键事实召回率 `fact_recall`、后期覆盖准确率 `override_accuracy`、数值约束保持率 `constraint_retention`、灾难性遗忘率 `catastrophic_forgetting` 与 Token 利用率 `token_efficiency`），并附 `test/evaluator.test.mjs` 基线自检。

## 二、两阶段长程 Mission 执行计划

1. **阶段 1（v1 · `POST /task`，`promptProfile: "research-studio"`）**：
   - 完成研究章程与语料审计；实现并对比 5 种压缩策略（`sliding-window`、`head-tail`、`salience-extractive`、`hierarchical-summary`、`artifact-pointer`）+ 2 组消融实验（去掉覆盖台账 / 去掉事实钉选），全量运行 5 种子 × 3 预算 × 3 长度实验；
   - 由 `research-studio-fact-checker` 独立复核全部主结论、统计显著性与置信区间；
   - 由 `research-studio-writer` 交付独立交互式 HTML 主报告（带自研 SVG 图表、帕累托前沿、置信区间图与消融对比）、Markdown 归档与会话 `document@1`，启动 `browser_preview` 完成真实视觉截图自检与编排器二次复图验收，收敛至 `completed`。
2. **阶段 2（v2 终态重开 · `POST /task/:id/message`）**：
   - 在 v1 终态后，直接向同一 Task 发送真实二期修订指令：
     1. 新增第 6 种混合策略 `hybrid-salience-pointer`，在完全相同的 5 种子协议下补齐实验并与前 5 种策略统计对比；
     2. 针对 `150` 轮长程区间增加**失效模式与错误分类剖析**（过期覆盖 / 数值约束丢失 / 依赖链断裂三类错误占比）；
     3. 由 `research-studio-fact-checker` 重新核查全部更新结论与排名变化；
     4. 更新独立 HTML 主报告与 Markdown 归档，补充 `v1 → v2` 修订日志，同时完整保留 v1 实验与证据产物。
   - 验证终态重开、二次多专家接力与第二次 `task_completion_decision` 收敛。

## 三、宣传物料与官网/文档升级范围

- **全新高分实拍物料**（`packages/web/public/media/showcase/`）：
  - `case-long-horizon-mission-dark-en.png` / `case-long-horizon-mission-dark-zh.png`：最新极简工作台呈现 `context-compaction-study` 长程 Mission（多专家接力、v1→v2 终态重开记录、`document@1` / 交付产物与可核查证据）。
  - `case-long-horizon-report-preview.png`：OpenCorvus 构建并经视觉验收的独立交互式 HTML 实证研究报告成品画面（含 KPI、帕累托前沿/置信区间图表、消融与失效剖析）。
  - `case-long-horizon-factcheck-dark-en.png`（或右侧栏 Deliverables / Agent Rail 视角）：展示多专家协作与独立 Fact-Check 证据闭环。
- **官网与文档升级**：
  - 将 `context-compaction`（长程多专家科研与 v1→v2 终态重开）提升为官网首页 **Case Gallery 第 1 位默认头号旗舰案例**（保留并精炼现有实拍案例与长程历史案例），提供三视角切换（工作台与多专家交付 / 独立交互式研究报告成品 / v1→v2 终态重开与核查证据）及专属协作关系图。
  - 新增双语深度案例实录页：`packages/web/src/content/docs/cases/long-horizon-research.mdx` 与 `zh-cn/cases/long-horizon-research.mdx`，并在 `astro.config.mjs` 侧栏置于 `Cases / 案例实录` 首位。
  - 升级根目录 `README.md` 与 `README.zh-CN.md` 案例总览，把该长程科研工程 Mission 置顶为核心代表作。

## 四、实测记录与结论

- **隔离服务与三步预检（`127.0.0.1:14958`）**：`SERVING_BUNDLE: main-DEH0CCWs.js`、`openaiConnected: true`、`solProjected: true`、`defaultOpenai: "gpt-6.1-sol"`。
- **阶段 1（v1 · `tsk_g00VdBqkNU00gzG8fWTz` · `Epoch 1`）**：
  - `research-studio-planner (×2) → research-studio-analyst (×2) → research-studio-fact-checker (×3) → research-studio-writer (×2)` + `orchestrator` 9 轮调度，共 **18 次执行轮次、75 项引擎产物**。
  - 完成 7 策略 × 240 轨迹 × 3 预算 × 5 种子 = **25,200 组评测**；期间 `writer` 平稳跨过原生上下文压缩并修复窄屏图表与证据 ID 问题，`orchestrator` 在独立验收中发现帕累托分类缺失并真实打回 `analyst → fact-checker → writer` 完成修复后封版 `completed`（`437.1 KB` HTML、`60.6 KB` Markdown）。
- **阶段 2（v2 终态重开 · `Epoch 2 → Epoch 4`）**：
  - 通过 `POST /task/tsk_g00VdBqkNU00gzG8fWTz/message` 重开终态 Mission，保留全部 82 份 v1 文件逐字节不变；新增 `hybrid-salience-pointer`（**+3,600 组评测，总计 28,800 组**）与 150 轮三分类失效剖析（`long-2000` 综合得分 `0.942875`，95% CI `[0.9313, 0.9531]`，过期覆盖错误 `0`，`4K/8K` 综合 `1.000000` 且三类失效全部归零）。
  - `research-studio-fact-checker` 独立复算全部 3,600 组回放、144 均值、474 置信区间、216 组 Holm-Bonferroni Wilcoxon 检验与 872 条主张映射：**零数值误差**（CI 最大偏差 `9.09e-13`，原始 p 值偏差 `0`）。
  - 真实记录超长预览恢复时的上下文溢出中断（`Epoch 2`）以及无图拒绝盲签（`Epoch 3`）；恢复 `64714` 静态预览端口后完成最新桌面复图验收并在 **Epoch 4 封版 `completed`**（累计 **5 小时 08 分、29 次执行轮次、140 项引擎产物、150 项交付物、91 条文件修改、962.6 KB 独立交互式 `report.html`、109.8 KB `report.md`、12 张桌面/窄屏自研 SVG 图表**）。
- **高分宣传物料与安全清理**：
  - 5 张 `2x Retina` PNG 全部经 `read_file` 人工视觉复核通过并发布至 `packages/web/public/media/showcase/`；全部临时服务已停止，临时 `auth.json` 已删除（`AUTH_DELETED: true`）。
