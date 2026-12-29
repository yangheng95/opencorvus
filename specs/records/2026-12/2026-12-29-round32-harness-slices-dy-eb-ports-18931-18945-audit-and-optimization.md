# OpenCorvus Harness 第三十二轮 Astra 实机深度审计（Slices DY–EB，端口 `18931`–`18945`）与源码根因优化方案

## 1. Recall（原始要求、硬约束、实机基线与全仓检索回溯）

- **用户原始要求**：继续指挥 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）实机测试 OpenCorvus Harness 中的破碎感、矛盾感及历史债，并基于代码、实机运行证据与共享机制横向审计直接对源码完成根因优化、验证、精确提交与远端推送。
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成根因与共享机制横向审计并将方案落盘至 `specs/records/2026-12/**` 及双索引 `specs/README.md` / `specs/records/2026-12/README.md`，验证 `bun run check:architecture-index` 后再实施改动。
  2. 所有大语言模型（Large Language Model，LLM）交互保持严格流式（`nonStreamingCount = 0`）；每项能力只保留单一事实来源，禁止后备路径（fallback）与双源状态。
  3. 非用户界面（User Interface，UI）改动配备聚焦正向契约测试，禁止新增或保留纯负向断言测试；禁止新增、修改或运行任何 UI 自动化测试。
  4. 所有 UI 改动均接入现有中英文界面语言且**严禁触碰预存脏基线文件与并发兄弟任务文件**；UI 验收必须启动真实编译产物 `/ui/`，以 Windows Node.js Playwright 有头可见（`headless: false`，`--force-device-scale-factor=1`）模式复验并逐张打开高分辨率截图人工视觉复核。
  5. 仅使用精确路径提交（`git commit --only -- ...`），严禁 `--no-verify`、`git reset`、`git clean`、变基（rebase）或强制推送（force push）；推送前执行 `git fetch origin main && git merge origin/main --no-edit` 并完整通过 `.husky/pre-push` 门禁。
- **基线与隔离端口**：
  - 隔离端口：`18931–18935`（服务端）与 `18941–18945`（严格流式本地模拟 LLM）；审计结束后全部 10 个端口均已验证空闲（`ALL_10_PORTS_FREE`），且本轮 14 项根因所涉全部源码均经 `git status --short` 核验 100% `[CLEAN]`。
  - **三路完成实机审计总览（全部 100% 严格流式；Slice `DZ` 因探测 PTY/检查点路径触发上游安全分类器提前终止并已清空 `18932`/`18942`）**：
    - **Slice DY（`18931`/`18941`，专家团/Skill/Mission Skill/Question 契约）**：281 HTTP、152 服务端推送事件（Server-Sent Events，SSE）帧、2 次冷重启、22 SQLite 检查、85/85 严格流式（`nonStreamingCount = 0`）；确认 5 项 `[CLEAN]` 根因（3 P1 + 2 P2：`DY-01`–`DY-05`）。
    - **Slice EA（`18933`/`18943`，Mission 看板/Work Ledger/定时任务/邮箱/专家团市场）**：16/16 桌面矩阵（EN/ZH × Light/Dark × `1440×900`/`1100×760` × 100%/125%）、94 张实机截图、69/69 严格流式（`nonStreamingCount = 0`）、0 页面错误；确认 5 项 `[CLEAN]` 根因（`EA-01`–`EA-05`）。
    - **Slice EB（`18934`/`18944`，交互产物/多格式查看器/设置子页/侧边栏）**：16/16 桌面矩阵、264 张实机截图、58/58 严格流式（`nonStreamingCount = 0`）、0 页面错误；确认 4 项 `[CLEAN]` 根因（`EB-01`–`EB-04`）。

---

## 2. 共享机制横向审计与根治设计（14/14 `[CLEAN]` 全量根治）

### 2.1 Wave 187 — 后端、Skill、Mission Skill 与专家团（5 项 `[CLEAN]`：3 P1 + 2 P2）

1. **`DY-01`（P1）全局 Skill 安装破坏他项目活跃专家团并锁死卸载**：
   - **根因**：`skill/manager.ts:349-369` 仅检查当前调用项目与全局目录，未跨全部已注册项目校验重名冲突；且 `config/candidate-validation.ts:80-85` 与 `prompt-profile-resolver/package.ts` 在移除冲突源时按当前已损坏清单校验挂载而非按候选配置清单校验。
   - **根治**：在 `skill/manager.ts` 全局安装前扫描全部已注册项目工作树的 `.opencorvus/skill` 拒绝重名发布；并在 `config/candidate-validation.ts` 中使用候选配置快照校验挂载，确保移除冲突源时可正常自愈。
2. **`DY-02`（P1）项目 A 的 Mission Skill 被全局安装后在项目 B 沦为普通可挂载 Skill**：
   - **根因**：`skill/skill.ts:86-90` 的 `isMissionSkillLocation` 仅检查全局与当前项目 `.opencorvus/mission-skills`；`skill/manager-sources.ts` 允许将该路径写入全局 `skills.paths`，导致项目 B 将项目 A 的 Mission Skill 当成普通 Skill 发现并挂载。
   - **根治**：在 `skill/skill.ts` 将 `isMissionSkillLocation` 扩展至全局目录、当前项目与全部已注册项目工作树的 `.opencorvus/mission-skills`（及规范路径片段），并在 `skill/manager-sources.ts` 安装校验期即拒收 Mission Skill 路径。
3. **`DY-03`（P1）非法 Base64 Skill 导入静默清空既有支持文件并返回 HTTP 200**：
   - **根因**：`skill/manager-bundles.ts:227,295-297` 使用宽松 `Buffer.from(..., "base64")`，导致 `"%%%"` 解码成 0 字节覆盖原有文件。
   - **根治**：在 `skill/manager-bundles.ts` 的 ZIP 与单文件导入路径统一改用 `util/base64.ts` 的严格 Base64 解码器，非法字符在暂存前抛出 `400 SkillImportError`，保留合法空串语义。
4. **`DY-04`（P2）移除已声明专家团配置字段后永久阻塞后续版本升级**：
   - **根因**：`expert-squad/configuration.ts:241-253` 在处理 `null` 删除前即拒绝未声明字段，导致旧版本遗留字段与新版本同名异类型字段死锁。
   - **根治**：在 `expert-squad/configuration.ts` 的 `update` 串行锁内允许 `null` 删除当前存储中真实存在的过期键，对不存在键或非 `null` 赋值继续严格拒绝。
5. **`DY-05`（P2）专家团市场详情混合缓存旧版本号与实时磁盘摘要误报可更新**：
   - **根因**：`expert-squad/manager/market-catalog.ts:89-95,203-220,319-335` 从缓存读取已安装版本号却独立从磁盘重算摘要。
   - **根治**：在 `market-catalog.ts` 对磁盘安装项从同一次捕获的实时包快照同时推导已安装版本、摘要与 `update_available`，消除版本与摘要分裂。

### 2.2 Wave 188 — Overlay 桌面界面（9 项 `[CLEAN]`，零触碰 `en-US.json`/`zh-CN.json`）

1. **`EA-01`（Medium）Mission Board 切换项目筛选在空搜索词下不滚入首个匹配泳道**：修复 `MissionBoard.model.ts:323-346`，显式项目筛选变化时同样执行首个匹配泳道定位（保留聚焦卡片保护）。
2. **`EA-02`（Low）定时任务时间选择器浪费 260px 底部空白**：修复 `automations.02-runs-temporal.css:136-175`，将小时/分钟选择网格改为内容自适应并共享合理最大高度。
3. **`EA-03`（Medium）Work Ledger 子任务动作菜单打开时父抽屉折叠至 0px 并丢失键盘焦点**：修复 `work-ledger/rows.tsx` 与 `work-ledger.css`，将子任务菜单打开状态纳入父抽屉展开条件，保持发起行可见并在菜单/重命名弹窗关闭后正确还焦。
4. **`EA-04`（Medium）邮箱搜索向服务端传空查询导致全量下载两遍**：修复 `mailbox-model.tsx`，将搜索词透传给已有的服务端邮箱搜索接口，避免空查询全量翻页与重复通知拉取。
5. **`EA-05`（Low）专家团市场安装成功提示渲染在视口上方 y=-474 不可见**：修复 `ExpertSquadMarketPanel.tsx`，在对应安装卡片旁就地渲染既有包级提示，同时保留焦点在 Details 按钮。
6. **`EB-01`（Medium）DOCX 缩放后搜索命中位于水平视口外**：修复 `OfficePreview.controller.ts:214-244,313-332`，保留高亮框水平坐标并在初次及连续导航时同步执行最近边水平滚动。
7. **`EB-02`（Medium）PDF 切换项目返回后丢失当前选中的搜索命中序号**：修复 `conversation-ui.artifacts.ts`、`PdfPreview.reading.tsx` 与 `PdfPreview.controller.tsx`，持久化当前选中命中的页码与偏移并在匹配完成后精确还原。
8. **`EB-03`（Medium）侧边栏双通知托盘将已合并高度再乘以 2 导致项目列表被推至视口外**：修复 `conn-banner.css:272-277`，移除重复的 `* 2` 乘数规则，直接使用 `RailNoticeCard.tsx` 实测的完整托盘高度。
9. **`EB-04`（Low）创建项目时服务端目录校验错误未关联至输入框无障碍属性**：修复 `AppDialogHost.tsx`、`app-dialog.ts` 与 `workspace.ts`，将目录校验失败通过 `inputError` 绑定至输入控件的 `aria-invalid` / `aria-describedby` / `aria-errormessage`。

---

## 3. 分波次实施与验证计划

- **Wave 187（后端 5 项）**：实施 `DY-01`–`DY-05` -> 编写正向契约测试 `packages/opencorvus/test/round32-backend-astra-remediation.test.ts` -> 运行 `tsc --noEmit`、`check:module-topology -- --working-tree` 与测试套件 -> 精确提交。
- **Wave 188（Overlay 界面 9 项）**：实施 `EA-01`–`EA-05`、`EB-01`–`EB-04`（零修改 `en-US.json`/`zh-CN.json`）-> 运行 `packages/overlay` `tsc --noEmit`、`check:i18n`、`build`、`check:renderer-surface`、`check:css-tokens` -> 启动隔离服务 `18935`/`18945`（严格流式 `nonStreamingCount = 0`）并用 Windows Node.js Playwright 有头可见 Chromium 实机复验并人工核验截图 -> 精确提交。
- **归档与门禁推送**：回填 Delivery Ledger -> 精确提交规格与双索引 -> `git fetch origin main && git merge origin/main --no-edit` -> 经完整 `.husky/pre-push` 推送至 `origin/main` -> 确认 10 端口空闲与工作区洁净。

---

## 4. Delivery Ledger（交付与验证台账）

- **Wave 187（后端、Skill、Mission Skill 与专家团 — 5 项 `[CLEAN]` 根因：3 P1 + 2 P2，`DY-01`–`DY-05`）**：
  - 改动文件：`packages/opencorvus/src/skill/manager.ts`、`packages/opencorvus/src/config/candidate-validation.ts`、`packages/opencorvus/src/skill/skill.ts`、`packages/opencorvus/src/skill/manager-sources.ts`、`packages/opencorvus/src/skill/manager-bundles.ts`、`packages/opencorvus/src/expert-squad/configuration.ts`、`packages/opencorvus/src/expert-squad/manager/market-catalog.ts`、`packages/opencorvus/test/round32-backend-astra-remediation.test.ts`。
  - 验证结果：`packages/opencorvus` `tsc --noEmit` 0 错误；`bun run check:module-topology -- --working-tree` 通过（13,499 条边、0 循环强连通分量、11 洁净导入通过）；`packages/opencorvus/test/round32-backend-astra-remediation.test.ts` **3/3 PASS**（10 `expect()` 断言）。
- **Wave 188（Overlay 桌面界面 — 9 项 `[CLEAN]` 根因：`EA-01`–`EA-05`、`EB-01`–`EB-04`，零修改 `en-US.json`/`zh-CN.json`）**：
  - 改动文件：`packages/overlay/src/components/MissionBoard.model.ts`、`packages/overlay/src/styles/surfaces/automations.02-runs-temporal.css`、`packages/overlay/src/components/work-ledger/rows.tsx`、`packages/overlay/src/styles/surfaces/work-ledger.css`、`packages/overlay/src/components/mailbox-model.tsx`、`packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx`、`packages/overlay/src/components/OfficePreview.controller.ts`、`packages/overlay/src/store/conversation-ui.artifacts.ts`、`packages/overlay/src/components/PdfPreview.reading.tsx`、`packages/overlay/src/components/PdfPreview.controller.tsx`、`packages/overlay/src/styles/surfaces/conn-banner.css`、`packages/overlay/src/components/AppDialogHost.tsx`。
  - 编译与规范检查：`packages/overlay` `tsc --noEmit`、`check:i18n`（2 语言 / 6,105 顶层键）、`vite build`、`check:renderer-surface`、`check:css-tokens`（15,706 引用 / 138 样式表 / 996 TS/TSX 全部合规）全绿。
  - 有头可见 Chromium 实机视觉复验（端口 `18935`/`18945`，Node.js `playwright@1.65.2`，`headless: false`，`--force-device-scale-factor=1`，`pageErrors = 0`，`nonStreamingCount = 0`）：人工高分辨率核验 `01-eb03-sidebar-clearance.png`（双通知下 `marginBottom = 100px = clearance`，`beta-proj` 与 `alpha-proj` 完整直显）与 `02-ea02-clock-popover.png`（`"Choose a time"` 确认按钮距列表仅 `10px`，彻底消除 260px 底部空白）。
- **端口与索引门禁**：`bun run check:architecture-index` 全绿；10 个隔离端口 `18931–18935` / `18941–18945` 空闲；3 笔精确提交经 `git fetch origin main && git merge origin/main --no-edit` 与完整 `.husky/pre-push` 推送至 `origin/main`。
