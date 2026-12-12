# 全仓 UI 设计违规深度审计与根因治理方案

> 日期：2026-12-12
> 范围：`packages/overlay`（Primitives、Surfaces 样式表、交互产物主题回退色与终端选区对比度）

## Recall

### 1. 用户原始要求
- 2026-12-12：`继续查违规的UI设计`
- 延续前序已确立的全局视觉与架构硬约束：
  - **彻底扁平**：非浮层表面零投影、零渐变、零顶部高光斜边、零悬停位移弹跳（`translateY(-1px)`）、零 3D 按键凸起阴影。
  - **克制黑白单色配色**：大面积卡片、横幅与行图标保持纯净黑白中性表面；语义色仅克制地用于小圆点、短文本状态标签、细状态指示条与 Diff 细节，严禁大面积铺染橙/红/绿/蓝背景或重复染色。
  - **黑白对比度安全与零色彩退化**：任何在浅色（`--accent: #18181b`）与深色（`--accent: #f4f4f5`）下把 `--accent` 与 `--bad` 混色（会产生泥棕色/嫩粉色）或缺少 `selectionForeground` 导致同色不可读的实现必须彻底根治。
  - **克制边框与一致几何**：虚线边框（`border-style: dashed`）仅允许用于真正的文件拖拽投放区，禁止用于交互功能菜单（如右侧 `Open tools`）或普通空状态卡片；消除“实线卡内套虚线框”的双层套娃；统一 Usage 图表微圆角与图例形状。

### 2. 已读资料与全仓审计证据
- 全仓扫描 `packages/overlay/src/styles/` 与 `packages/overlay/src/components/` 的 `box-shadow`、`translateY`、`dashed`、`color-mix`、硬编码十六进制色值与内联 `style`，并结合隔离 QA 服务（端口 `14897`）对剩余 13 个产品面板执行 Light / Dark 共 26 张 2x 有界面实拍（`Tasks`、右侧检视栏 `Open tools`、上下文弹窗、`Usage`、`Network`、`Scheduled tasks`、`Squad Market`、`Installed Expert Squads`、`Providers`、`Skill Library`、`MCP Connections`、`Memory & Context`、`About`）。

---

## 违规清单与根因分析

### A. 残余立体效果（阴影、悬停弹跳、3D 按键边）
1. **主对话画布与首页动作带非浮层阴影**：`conversation.css` 中 `.chat`（L2996）仍带 `box-shadow: var(--shadow-md)`，`.chat-home-action:hover`（L227）仍带 `var(--shadow-md), var(--surface-highlight-bevel)`。
2. **5 处卡片悬停位移 `translateY(-1px)` 与抬升投影**：
   - `mission-board.css:340-341`（`.mission-board-card:hover`）
   - `automations.css:263-264`（`.automation-suggestion:hover`）
   - `settings.css:2842-2843`（`.expert-squad-market-card:hover`）
   - `side-chat.css:176-177`（`.side-chat-suggestion:hover`）
   - `activity.css:237-238`（`.screenshot-browser-card:hover`）
3. **非浮层内联卡片/按钮/选框带重阴影或光晕（6 处）**：
   - `card.css:1099`（`.interaction-card` 带 `--shadow-md`）与 `card.css:1680-1681`（`agent-reply-send` 带 `0 2px 8px` 发光影）
   - `floating-status-hud.css:46`（`.oc-global-dock` 底部常驻状态栏带 `--shadow-md`，在浅色 Tasks 页底部形成脏灰阴影）
   - `inspector.css:476-478, 497-498`（浏览器选框与序号标带 `0 12px 34px` / `0 8px 28px` 大光晕）
   - `messages.css:976-977, 1047-1048, 1101-1102`（图片预览浮层写死原始阴影数值而非统一浮层 token `--shadow-md` / `--shadow-lg`）
4. **3D 拟物键盘按键底阴影（3 处）**：`cmdk.css:240, 430`（`.cmdk-hint-key`、`.cmdk-item-shortcut`）与 `settings.css:2576`（`.about-disclosure kbd`）残留 `box-shadow: 0 1px 0 ...`。

### B. 配色越界、单色混色失真与对比度风险
5. **大面积彩色警告/通知底面污染（2x 实拍直接暴露）**：
   - `primitives/feedback.css:18-37`（`.oc-feedback[data-tone="info|success|warning|error"]` 整块背景铺染 7%–8% 彩底）及 `settings.css:1321-1325`（`.skill-load-issue` 在 `Skill Library` 渲染为两块刺眼土黄/浅橙大卡片）。
   - `conn-banner.css:22-25, 30-33, 73-77`（`.conn-banner` 与 `.memory-banner` 整条横幅铺染 12%–18% 红/橙底色）。
   - 治理：大表面统一为纯净黑白中性底（`var(--surface-inset)` / `var(--dialog-bg)` + `var(--border)`），语义色仅克制地落在 `3px` 左侧极细圆角状态指示条（`.oc-feedback::before`）、状态圆点或紧凑徽标文字上。
6. **黑白单色下 `color-mix(--accent, --bad)` 混出泥棕色/嫩粉色（2 处）**：
   - `mission-board.css:9`（`--mission-board-review-accent`）与 `settings.css:4820-4822`（`.log-source[data-source="pipeline"]`）原假设 `--accent` 为蓝色以混出紫色；收敛黑白主题后在浅色混出泥棕、深色混出粉红。统一改为克制的 `var(--info)` 并保持胶囊底面纯平中性 `var(--surface)`。
7. **列表行图标与右侧状态徽标双重重复染色（2x 实拍直接暴露）**：
   - `settings.css:4342-4356`（`Providers` 页 `.provider-row-mark[data-tone="ok"]` 绿框绿字与右侧绿色 `Connected` 徽标重复）、`settings.css:3001-3004`（`Installed Expert Squads` 页 `Dynamic` 左侧绿图标与右侧 `Effective active` 重复）、`settings.css:2870-2874`（`Squad Market` 已安装徽标重复染绿）。
   - 治理：左侧字母/图标标识统一回归高级中性黑白，语义状态色仅由右侧状态徽标唯一承载。
8. **交互产物残留过时蓝色 Fallback 与深色终端选区对比度缺陷**：
   - `McpAppArtifact.tsx:91, 94`：过时紫蓝 `#7c9cff` 与旧圆角 `6px` 回退值更新为 `#f4f4f5` 与 `12px`。
   - `TerminalArtifact.tsx:75, 77, 133`：过时钴蓝 `#2f7ed8` / `#d7e3f8` 更新为单色回退，并补充 `selectionForeground: var(--text-on-accent)`，修复深色主题下白色选区底配浅灰字不可读的问题。

### C. 虚线边框滥用、双层套娃框与图表几何不统一
9. **非拖拽区滥用虚线边框与双层套娃（9 处，实拍直接暴露）**：
   - 右侧检视栏 `Open tools` 可点击菜单（`workspace.css:1183`）竟带虚线框；`Scheduled tasks`（`automations.css:215`）、`MCP Connections`（`settings.css:2191`）、`Memory & Context`（`settings.css:908, 4942` 更出现实线大卡套虚线小卡双层套娃）、`permission-records`（`settings.css:84`）、`expert-squad` 空态（`settings.css:3598, 3772`）及 `composer-reference-empty`（`composer.css:1226`）。
   - 治理：仅保留真正文件拖拽区的虚线（`composer.css:546` 拖拽环、`settings.css:1448` `Drop Skill Source`）；其余全部改为纯平实线发丝线或无内框留白（彻底消除 `Memory & Context` 双层框）。
10. **Usage 面板图标底色与热力图几何不一致（实拍直接暴露）**：
    - `usage.css:32-42`（`.usage-profile-mark` 去除半透明灰光底改为扁平 `var(--surface-inset)` + `var(--oc-radius-soft)`）、`usage.css:532`（去除硬编码 `white` 字面量改为纯平 `var(--accent)`）、统一热力图单元格与图例圆角（`calc(4px * var(--ui-scale))`）以及构成图圆点（`var(--oc-radius-pill)`）。

---

## 第 2 轮二级页面与残余违规补充治理（2026-12-12）

通过实拍 19 个二级页面/弹窗/浮层（Composer 弹出菜单、Side Chat、Create Mission、Chat/Work/Mission Skills/Channel/Archive/Release notes、About 展开态、Provider 展开态、Expert Squad 详情、Squad Market 详情、Skill 详情、Add MCP 表单、New automation）并结合全仓 `color-mix` / `border-radius` 复扫，新增定位并治理以下 4 类违规：

1. **`oc-feedback` 纵向堆叠错位与 `Side Chat` 红底覆盖（实拍 `04-dark-side-chat.png` 直接暴露）**：
   - `.side-chat-panel > .oc-feedback` 设置 `flex-direction: column`，使原 flex 子项 `::before` 状态条变形，且 `.side-chat-panel > .oc-feedback[data-tone="error"]` 仍硬覆写红底红框。
   - 治理：`feedback.css` 改用绝对定位内嵌左侧 `3px` 圆角状态条 + `padding-inline-start` 留位，同时兼容横向与纵向布局；删除 `side-chat.css` 的红底覆盖。
2. **残余 10 处大面积红/橙/绿铺底告警/错误卡片与光晕**：
   - `sidebar.css`（未读通知整行铺黄与 `.task-list-error` 红底红框 + 4px 发光晕）、`mailbox.css`（注意项整卡铺黄）、`automations.css`（目标会话卡片整块铺红/绿）、`inspector.css`（评审卡/证据行/问题行整卡铺红/绿/黄）、`messages.css`（`.msg-tool-error`、`.msg-artifact-app__confirmation/error`、`.msg-work-details__event[data-status="error"]`、`.msg-patch` 整块铺色）、`settings.css`（`.log-copy-feedback`、`.expert-squad-evolution-issues`、`.expert-squad-agent-access-error`、`.expert-squad-recovery` 整卡铺色）、`conversation.css`（产物检视错误卡与任务错误图标底色）、`mission-board.css`（`.mission-create-form__error` 红底）、`card.css`（`.card__agent-reply-error` 红底）。
   - 治理：全部回归纯净黑白中性表面（`var(--surface)` / `var(--surface-inset)` + `var(--border)`），语义色仅克制地落在左侧 `3px` 内嵌指示条、小图标或短状态文本/徽标上。
3. **`Providers` 展开行双层套娃框与图标对齐错位（实拍 `09-dark-provider-detail.png` 直接暴露）**：
   - `settings.css` 中 `.provider-catalog-row:has(.provider-row-key)` 在已有 `20px` 圆角外框的 `.provider-flat-list` 内再次绘制 `border + border-radius: 20px + padding`，形成双层嵌套边框并使首行图标相对下方行右偏 `16px`。
   - 治理：`.provider-flat-list` 启用 `overflow: hidden`，展开行改为满宽平铺内嵌底色（无内边框、无错位缩进），确保上下行首字母徽标垂直 100% 对齐。
4. **单行折叠条 `20px` 过度圆角变形与废弃彩色 Token 清理（4 个页面实拍暴露）**：
   - `.about-disclosure`、`.about-shortcuts`、`.mission-skill-directories-disclosure`、`.conversation-capability-tools-disclosure` 在 `40px` 单行高度下使用 `20px` 圆角形成胶囊状香肠端头；统一收敛为 `--oc-radius-medium`（`16px`），与 `.expert-squad-overview-note` 对齐。
   - 清理全仓零引用的 3 个废弃彩色 Token：`--oc-brand-claude-code`、`--oc-brand-gemini`（`design-language.css`）及 `--brand-ember`（`light.css` / `dark.css`）。

---

## 验收清单

1. `bun run check:architecture-index`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay check:css-tokens`
2. `bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`
3. 隔离端口（`14897`）重新实拍 Light & Dark 2x 有界面截图，逐张复核 `Tasks`、右侧检视栏 `Open tools`、`Usage`、`Scheduled tasks`、`Squad Market`、`Installed Expert Squads`、`Providers`、`Skill Library`、`MCP Connections`、`Memory & Context`、`About` 与命令面板，确认零控制台错误且全部违规项均已视觉根治。
