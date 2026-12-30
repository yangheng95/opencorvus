# 第五十轮（Slices GS–GV）全栈实机审计与根因优化方案

- **日期**：2026-12-30（归档日期沿用 `2026-12-29` 月度序列命名）
- **基线提交**：`1a77ef1b2`（`main`）
- **隔离端口段**：服务端 `19291–19295` / 严格流式模拟大语言模型（LLM，Large Language Model）`19301–19305`（`nonStreamingCount = 0`）
- **范围与交付波次**：
  - **Wave 222（后端核心，9/10 `[CLEAN]`）**：`GS-01..GS-05` + `GT-01..GT-03` + `GT-05`（覆盖转移产物剥离完整多行旧标题消除搜索残留、存活 Work Side Chat 统一账本资格/经验与置顶判定、项目记忆搜索改用项目局部相关度评分消除跨项目干扰、技术字面加分两端统一 NFC 归一化、下划线符号与标识符分词对齐、拒绝创建 Task 前先校验幂等键与查询参数防残留空 Git 项目、`POST /shutdown` 校验重复 JSON 键防误杀存活问题、审批与 RSI 变更拒绝孤立 UTF-16 代理对、RSI 预算微美元精确十进制字面校验防静默四舍五入）；`GT-04`（项目注册期初始化与回填 RSI 工厂指针）显式顺延至独立 RSI 生命周期波次。
  - **Wave 223（Overlay 界面，10/10 `[CLEAN]`，零 `i18n/*.json` 改动）**：`GU-01..GU-05` + `GV-01..GV-05`（覆盖未修改 Add MCP 表单首次点 Edit 原子切换编辑态、MCP 编辑器关闭/保存后滚显目标行、专家团市场 Load More 自动聚焦首个新增详情按钮、专家团市场刷新保留已加载分页防丢失第二页、窄宽重开全屏 Space 焦点回退至可见关闭按钮、右栏溢出菜单关闭唯一匹配项后焦点回到筛选框、Side Chat 回答后恢复焦点至 Side Chat 输入框而非主对话、紧凑分栏 Side Chat 权限卡片暂停粘底并显露标题、归档恢复横幅改为常规流避免遮挡聚焦删除按钮、版本说明统一归一化前置 `v` 版本前缀）。

---

## 1. Recall（需求、硬约束与已读资料）

### 1.1 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 硬约束与验收指标
1. 严格遵守 `AGENTS.md`：只修复真实根因与单一事实来源；所有 LLM 交互保持 100% 流式（`nonStreamingCount = 0`）；严禁新增/运行 UI 自动化测试。
2. 工作区安全：保留所有并行基线脏文件，精确路径提交；`specs/README.md` 与 `specs/records/2026-12/README.md` 仅暂存本轮精确 1 行索引新增；推送前 `git fetch origin main && git merge origin/main --no-edit`，严禁 `--no-verify`。
3. 验收门禁：后端通过 `packages/opencorvus/test/round50-backend-astra-remediation.test.ts`、`check:module-topology -- --working-tree`、`typecheck`；界面通过 `packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens` 及隔离端口 `19295`/`19305` 有头 Chromium 实机目视复核。

### 1.3 四路隔离 Astra 只读实机审计摘要
| 切片 | 端口（服务/Mock） | 实机证据规模 | `[CLEAN]` 发现数 | 报告文件 |
| --- | --- | --- | --- | --- |
| `GS`（Space/Memory/Ledger） | `19291` / `19301` | 252 HTTP、100 SQLite、125 流式（0 非流式） | 5（5 P2） | `scratch/r50/slice-gs/GS-audit.md` |
| `GT`（RSI/Interactions/HTTP） | `19292` / `19302` | 268 HTTP、96 SQLite、54 流式（0 非流式） | 5（2 P1 / 3 P2） | `scratch/r50/slice-gt/GT-audit.md` |
| `GU`（Space/RSI/Squad/MCP UI） | `19293` / `19303` | 155 PNG、0 pageErrors、31 流式（0 非流式） | 5（5 Medium） | `scratch/r50/slice-gu/GU-audit.md` |
| `GV`（Dock/SideChat/Archive UI） | `19294` / `19304` | 70 PNG、0 pageErrors、26 流式（0 非流式） | 5（3 High / 2 Medium） | `scratch/r50/slice-gv/GV-audit.md` |

---

## 2. Wave 222：后端根因修复清单（9/10 `[CLEAN]`）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GS-01` | P2 | 多行标题源会话删除后，转移的产物搜索索引残留旧标题第二行 | `packages/opencorvus/src/artifact-space/session-projection.ts` | 按原 `owner_title` 完整前缀（含多行换行）剥离旧标题再拼接新所有者标题并同事务更新 FTS 索引 |
| `GS-02` | P2 | 存活的 Work Side Chat 在归档列表中显示为 `work`，却无法按 `work` 搜索或置顶 | `packages/opencorvus/src/work-ledger/candidate-query.ts`、`packages/opencorvus/src/server/routes/work-ledger.ts` | 统一复用继承 `experience` 与已脱钩 Side Chat 资格判定用于归档搜索与置顶接口 |
| `GS-03` | P2 | 跨项目 Beta 编辑记忆改变 Alpha 的首选记忆引用排序 | `packages/opencorvus/src/memory/search.ts` | 基于项目局部命中词频与文档统计计算相关度分数，消除共享 FTS 跨项目语料 IDF 漂移 |
| `GS-04` | P2 | 等价 Unicode 拼写（NFC vs NFD `e\u0301`）改变记忆搜索首选结果 | `packages/opencorvus/src/memory/search.ts` | 在字面加分比较前对查询词与标题/正文两侧统一调用 `normalizeMemoryText` |
| `GS-05` | P2 | 下划线查询 `__` 漏检且 `__init__` 将普通词 `init` 排在标识符之前 | `packages/opencorvus/src/memory/search-text.ts`、`packages/opencorvus/src/memory/search.ts` | 对齐 FTS 分词器，将纯下划线/符号词路由至字面匹配并为含下划线标识符保留精确字面优先级 |
| `GT-01` | P1 | 冲突幂等键导致 `POST /task` 返回 400 前已提前建目录并初始化注册 Git 项目 | `packages/opencorvus/src/server/http-app.ts` | 在调用 `task-create-preflight` 建目录与注册项目前先校验 `Idempotency-Key` / `X-Request-Id` / `requestID` 冲突 |
| `GT-02` | P1 | 带重复 JSON 键的 `POST /shutdown` 被放行关服并遗弃存活问题 | `packages/opencorvus/src/server/routes/app.ts` | 关服入口接入既有 `validateEmptyOptionalJsonBody` 拒绝非法/重复键请求体，保留空体关服 |
| `GT-03` | P2 | 转义孤立代理对 `\ud800` 写入审批账本与 `rsi_operation.idem` 破坏 UTF-8 | `packages/opencorvus/src/permission/authority-contracts.ts`、`packages/opencorvus/src/rsi/contracts/mutations.ts` | 使用既有 `unicode-schema.ts` 校验器在落库前拦截孤立 UTF-16 代理对并返回 400 |
| `GT-04` | P2 | 未打开过 overview 前直接读 RSI 工厂资产/差异返回 404 | 顺延 | 需在项目注册期初始化工厂指针并回填历史项目，显式顺延至独立 RSI 生命周期波次 |
| `GT-05` | P2 | RSI 预算 `0.9999999999999999999999999` 经浮点乘法四舍五入为 1 美元被误接纳 | `packages/opencorvus/src/server/routes/rsi.ts` | 直接校验原始十进制字面小数位数（最多 6 位微美元），拒绝超精度小数返回 400 |

---

## 3. Wave 223：Overlay 界面根因修复清单（10/10 `[CLEAN]`，零 `i18n/*.json` 改动）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GU-01` | Medium | 打开未修改的 Add MCP 表单后首次点 Edit 只关闭表单不进入编辑态 | `packages/overlay/src/components/settings/skill-market/mcp-operations.ts` | 读取配置期间保留原 pristine 草稿，返回后原子替换为水合后的编辑草稿 |
| `GU-02` | Medium | MCP 连接编辑器按 Esc/保存后恢复焦点至滚出视口的按钮 | `packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts`、`mcp-operations.ts` | 布局稳定后确认该行仍持焦并调用 `scrollIntoView({ block: "nearest", inline: "nearest" })` |
| `GU-03` | Medium | 专家团市场点 Load More 后焦点停在底部按钮跳过新增 12 张卡片 | `packages/overlay/src/components/settings/market-model.tsx` | 记录触发按钮与首个新增包标识，渲染后若用户未移焦则滚显并聚焦首个新增包的 Details 按钮 |
| `GU-04` | Medium | 安装第二页专家团触发刷新后整个第二页被清空并回退到 12 张 | `packages/overlay/src/components/settings/market-model.tsx` | 区分查询/作用域变更与刷新；刷新时按已加载数量重新读取并保留第二页卡片 |
| `GU-05` | Medium | 窄宽下重开全屏 Space 时标题与还原按钮隐藏，焦点掉回 RSI 停靠栏 | `packages/overlay/src/app/artifact-space-actions.ts` | 布局后解析可见且启用的焦点目标，标题与还原隐藏时回退至可见检查器关闭按钮 |
| `GV-01` | Medium | 右栏溢出菜单关闭唯一匹配标签后焦点掉回 `BODY` 且 Esc 失效 | `packages/overlay/src/components/right-dock/views.overflow.tsx` | 关闭标签后若菜单仍打开，将焦点移至相邻行或空态时的筛选输入框 |
| `GV-02` | High | Side Chat 回答问题或拒绝权限后焦点被抢到主对话 `#chatTextarea` | `packages/overlay/src/components/SideChatPanel.tsx`、`InteractionCard.tsx` | 传入所属会话输入容器引用，提交完成后仅恢复该会话的可见输入框焦点 |
| `GV-03` | High | 紧凑分栏 Side Chat 中新权限卡片粘底导致「本次允许/项目允许」按钮被裁切 | `packages/overlay/src/components/SideChatPanel.transcript.tsx` | 检测到新待审批权限时暂停粘底跟随并滚显请求标题与操作区 |
| `GV-04` | High | 归档页粘性恢复成功横幅遮挡下方聚焦的删除按钮 | `packages/overlay/src/styles/surfaces/settings.10-archive.css` | 将恢复成功反馈保持在常规流中（移除 `position: sticky`），避免覆盖列表操作按钮 |
| `GV-05` | Medium | 版本说明搜索带 `v` 前缀（如 `v0.3.16`）时预览与跳转高亮失效 | `packages/overlay/src/components/settings/ReleaseNotesPanel.tsx` | 预览摘要、高亮匹配与详情跳转统一使用与过滤一致的去 `v` 归一化查询词 |

---

## 4. 交付账本

- **Wave 222（后端 9/10 `[CLEAN]`，`GT-04` 显式顺延）提交**：`2bd47ed2c`（`packages/opencorvus` 9 个源码文件 + `round50-backend-astra-remediation.test.ts`）
- **Wave 223（Overlay UI 10/10 `[CLEAN]`，零 `i18n/*.json` 冲突）提交**：`84db39b8f`（`packages/overlay` 9 个源码文件）
- **文档与索引归档提交**：本提交（`2026-12-29-round50-harness-slices-gs-gv-ports-19291-19305-audit-and-optimization.md` + `specs/README.md` + `specs/records/2026-12/README.md`）
- **验证摘要**：
  - 后端门禁：`bun test packages/opencorvus/test/round50-backend-astra-remediation.test.ts`（2 pass / 0 fail / 5 expect）、`bun run check:module-topology -- --working-tree`（0 静态环，2175 模块 / 13237 静态边）、`bun run --cwd packages/opencorvus typecheck` 全部通过。
  - 界面门禁：`bun run --cwd packages/overlay typecheck`、`check:i18n`（2 locales / 6138 top-level keys）、`build`（`build:vite` + `check:renderer-surface`）、`check:css-tokens`（16073 引用 / 300 令牌 / 138 样式表 / 1001 TS/TSX 文件）全部通过。
  - 实机复验：隔离端口 `19295`/`19305` 可见有头 Chromium 运行 `verify-r50.mjs` 返回 `VERIFY_R50_OK`（`nonStreamingCount: 0`、`pageErrors: []`），人工审图复核 `r50-gv05-release-notes-vprefix-150.png` 与 `r50-gv04-archive-150.png` 均通过，全部 10 个端口（`19291–19295`、`19301–19305`）已完全释放。
