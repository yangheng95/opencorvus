# 对齐 DeepSeek Harness (`dsh`) 的全局 KV 缓存与运行态状态栏设计方案

> 日期：2026-12-10（2026-12-11 基于 `deepseek-ai/deepseek-harness` 一手源码彻底重构）
> 范围：`packages/overlay` 输入框下方统计停靠栏（Composer Stats Dock）、非对话页全局居中悬浮态、三枚独立诊断弹层与诚实 KV（Key-Value，键值）命中率格式化

---

## Recall

- **用户原始要求与纠偏反馈**：
  1. “kv命中率要和deepseek harness一样全局显示在悬浮状态中，你先调查dsh支持显示那些状态，再设计方案实现。状态栏要美”
  2. “你这个悬浮状态属于是敷衍和不负责任，莫名其妙的位置，莫名其妙的布局，莫名其妙的可视化效果，你参看一下dsh怎么画的，放哪儿，怎么设计”
- **初版问题根因复盘**：
  1. **位置错误**：初版未核对 `dsh` 一手源码，把状态栏硬塞在视口右下角死角，并额外把输入框往上硬顶 48px，造成与输入框、对话流完全割裂的“右下角孤儿贴片”。
  2. **布局与视觉噪音**：初版把所有指标塞进一枚带厚重边框、发光状态点、折叠箭头的胶囊，再弹出一张包含多层套娃方框的大仪表板；而 `dsh` 的核心审美恰恰是**极度克制的无边框透明轻量行** + **三枚各自独立、点击原位向上展开的瑞士风极简弹层**。
  3. **可视化与精度粗糙**：缺少 `dsh` 最具辨识度的 **14×14px SVG 环形上下文仪表（`ContextMeter`）** 与 **4px 细高分段条**；KV 命中率使用简单 `round1`，会把 `99.96%` 错舍入为虚假的 `100%`。
- **一手参考源码（`github.com/deepseek-ai/deepseek-harness@master`）**：
  - `packages/client/ui-conversation/src/client/skeleton/InputBar.tsx` & `InputBar.module.css`（`conversation.composer.dock` 居中停靠在输入框卡片正下方 `4px`，预留 `22px` 单行高度）
  - `packages/client/ui-chat/src/client/chat/StatsPills.tsx` & `StatsPills.module.css`（`ActivityPill` + `UsagePill`，透明底无边框 `padding: 1px 8px; border-radius: sm; font-size: 12px; color: tertiary`，仅 hover/expanded 轻泛底色）
  - `packages/client/ui-chat/src/client/chat/stat-dialog.module.css` & `TurnUsagePanel.tsx`（点击锚定正上方 8px 弹出极简卡片：`padding: 16px`，顶栏左图标标题 + 右等宽精确计数，一条 `0.5px` 分割线，下方纯 2 列 `<dl>` 无套娃卡片，零值隐藏 `cacheWrite`，推理 Token 折叠在输出行尾）
  - `packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx` & `ContextMeter.module.css`（14×14px SVG 进度环 `r=5.5, stroke-width=2` + 百分比，点击弹出 `264px` 轻浮卡片：标题行左“上下文已用 N%”右 `~已用 / 上限`，中间 `4px` 圆角分段条 `gap: 1px`，下方 `8×8px (radius 2px)` 色块明细行）
  - `packages/client/ui-chat/src/client/chat/token-format.ts`（诚实命中率 `formatCacheHitPercent`：常规展示整数，接近 100% 但未完全命中时自动扩展最小小数位如 `99.5%`/`99.95%`，仅全命中返回 `100%`；无计费输入返回 `null` 隐藏）

---

## 一、精确重构设计

### 1. 位置与全局可见策略（与 `dsh` 同轴，零孤儿角标）
- **对话页与首页（主场景，直接复用浮动 Composer 轴线，位于输入框正上方）**：
  - 按用户要求调整为直接挂载在 `packages/overlay/src/components/ChatComposer.tsx` 的 `.chat-composer-stack` 顶部、紧贴 `<form class="chat-input">` 正上方居中（`.oc-composer-dock`：`display: flex; align-items: center; justify-content: center; gap: var(--ui-gap-lg); padding-bottom: var(--ui-gap-3xs); min-height: calc(22px * var(--ui-scale));`）。
  - 输入框保持原生底部留白，三枚无边框轻态控件优雅悬浮在输入框正上方；点击任意控件向上展开诊断浮窗时直接延伸至对话阅读区上方，**完全不遮挡输入框内的编辑与控制区**。无论左侧栏折叠、右侧 Dock 打开或窗口缩放，状态栏始终严丝合缝居中于输入框正上方。
- **非对话页（多步任务看板 Mission Board / 设置 Settings 等无 Composer 页面）**：
  - 仅在主对话 Composer 不可见时，在 `.workspace-page-stack` 底部**正中**呈现一枚轻薄磨砂悬浮底座（同样承载同一组 `dsh` 风格轻态按钮），保证 KV 命中率与用量在全产品任意页面皆可一眼观测、点击即查，绝不退回莫名其妙的右下角贴片。

### 2. 三枚独立轻态控件（严格对齐 `dsh` 视觉克制）
静息态全部为无边框、透明底、`12px` 等宽对齐数字（`tabular-nums`）、柔和三级文字色（`var(--text-muted)`），仅在 hover 或弹层展开时出现轻柔底色（`var(--hover-wash)`）：

1. **会话活跃胶囊（`ActivityPill`）**：
   - 图标：`gauge`（14px 线框图标）。
   - 静息文案：`3 轮 9 步` / `3 turns 9 steps`（有智能体运行中时以柔和 `·` 衔接 `1 运行中` / `1 active`）。
   - 点击正上方弹出 **会话统计 / Session statistics** 极简 `<dl>` 浮窗（`min-width: 280px`）：标题 + 轮步计数、细分割线、智能体状态、最近一步 KV 命中率、缓存停滞步数、上下文压缩次数、Git 分支，以及按需加载的高占用工具输出 Top 3（同样采用无框 2 列排版）。
2. **Token 用量与 KV 命中率胶囊（`UsagePill`）**：
   - 图标：`database`（14px 线框图标）。
   - 静息文案（精确复刻 `dsh`）：`577.3K tok · 缓存命中 64%` / `577.3K tok · Cache hit 64%`（首页无会话时安静展示 `今日 72.1M tok · 缓存命中 85%`；无计费输入时自动省略缓存段，绝不显示虚假 `0%` 或 `KV —`）。
   - 点击正上方弹出 **Token 用量 / Token usage** 极简 `<dl>` 浮窗（`min-width: 300px`）：
     - 顶栏左 `[database] Token 用量`、右等宽精确千分位总数（如 `577,342 tok`）；
     - 一条细分割线，**零嵌套方框**；
     - 纯 2 列 `<dl>`：`提供方 / 模型`、`缓存命中`（精确 1 位或诚实扩展小数）、`未缓存输入`、`缓存读取`、`缓存写入`（仅非零时显示，与 `dsh` 一致）、`输出`（推理 Token 非零时行尾附注 `（其中推理 ...）`）、`费用`（仅 `> 0` 时显示）；
     - 底部细分割线下方提供极轻量的 `当前会话 · 今日全局` 文本切换与 `完整用量 ↗` 直达链接。
3. **上下文环形仪表（`ContextMeter`）**：
   - 图形：**14×14px SVG 圆形进度环**（`r=5.5`, `stroke-width: 2`, `stroke-linecap: round`, `rotate(-90 7 7)`）+ 百分比（`21%`；当模型未声明上限时展示 `~63.5K` 且绘制半透轮廓环）。仅当占用 ≥75% / ≥90% 时弧线柔和转向 `--warn` / `--bad`。
   - 点击正上方弹出 `268px` 轻浮面板：
     - 顶栏左 `上下文已用 21%`、右 `~63.5K / 400K`；
     - `4px` 细高圆角分段条（`gap: 1px`），按实际分桶比例着色（缓存读取 / 未缓存输入 / 缓存写入）；
     - 下方极简 `<dl>` 行配 `8×8px (border-radius: 2px)` 方形色标。

---

## 二、持续目标（Continuous Goal）集成至悬浮 HUD（2026-12-11 增量）

- **用户要求**：“把goal也做到hud上，点击展开和编辑goal”
- **单源架构约束（严格遵循 `specs/current/architecture/continuous-goal.md`）**：
  - 主对话与首页仅保留**唯一** `ContinuousGoalControl` 实例、唯一 HTTP 投影（`loadContinuousGoal` + `listenContinuousGoalRefresh`）与唯一表单草稿状态，绝不复制第二份 Goal Store。
  - 为 `ContinuousGoalControl` 新增 `presentation="hud"` 模式：由 `App.tsx` 构造唯一的 `ContinuousGoalControl` 实例并通过 `composer(openGoalForm, goalHud)` 传入 `ChatComposer` → `FloatingStatusHud`，直接以首枚胶囊形态呈现于输入框正上方的 `.oc-composer-dock` 内；同步移除顶部标题栏与首页中重复的独立“持续目标”入口及顶栏全宽横幅（`SideChatPanel` 维持自身独立 `compact` 模式不受影响；`/goal`、`+` 菜单与 `Ctrl/Cmd+K` 均继续触发同一 HUD 弹层展开）。
- **静息胶囊与点击展开编辑体验**：
  - **静息态（`.oc-goal-pill`，与其余三枚 HUD 控件完全等高同基线）**：
    - 未设置目标：`[goals]` `持续目标`（柔和三级灰，与其余 HUD 控件浑然一体）。
    - 已存在目标：展示目标图标、状态标签（`进行中` / `已暂停` / `已阻塞` / `达预算` / `已完成`）与紧凑进度或目标摘要（`active` 轻点主题色、`blocked`/`budget_limited` 轻点警告色、`complete` 轻点成功色）。
  - **点击原位向上展开编辑浮窗（`.oc-goal-popover`，`placement="top"`, `gutter={8}`，绝不遮挡输入框）**：
    - 无目标时直接呈现**内联创建表单**（目标描述 `AutoGrowTextarea` + 可选 Token/自动轮次预算 + `开始执行目标`）。
    - 已有目标时直接呈现**详情与内联编辑面板**（完整目标正文、原因/证据、更新时间、累计用量、一键暂停/恢复、内联编辑 Token 与自动轮次预算、保存后恢复复选框、切换标记完成与填写完成证据、已完成态发起新目标、内置“了解目标”说明切换）。
    - 后端契约保持不变：目标正文创建后不可变，预算/状态/完成证据均在弹层内直接编辑提交，保留乐观锁冲突审阅与原生表单校验。

---

## 三、实施与验收标准

1. 在 `Icon.lucide.ts` 注册 `database` 与 `gauge`；扩展 `UsageAggregate` 增补 `turnCount` 与 `stepCount`（单源 O(depth) 增量维护）。
2. 在 `floating-status-telemetry.ts` 完整移植 `dsh` 的诚实 `formatCacheHitPercent` 算法与精确千分位/紧凑计数逻辑；在 `continuous-goal-presentation.ts` 增补 HUD 目标胶囊摘要纯函数，并覆盖正向单元测试。
3. 重构 `FloatingStatusHud.tsx`、`ContinuousGoalControl.tsx`、`ChatComposer.tsx`、`Conversation.tsx`、`App.tsx` 与 `floating-status-hud.css`，实现输入框正上方四控件一体 HUD（`Goal` + `Activity` + `Usage/KV` + `ContextRing`）及原位向上展开编辑弹层。
4. 通过 `check:css-tokens`、`check:i18n`、`typecheck`、单元测试、`build` 与真实可见 Chrome 暗色/浅色 × 中英双语（覆盖无目标创建、已存在目标展开编辑、暂停/恢复交互）逐帧视觉复核。
