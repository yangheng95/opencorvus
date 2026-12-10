# Corvus Satin（羽缎瓷感）OpenCorvus Harness UI/UX 重构设计稿

本目录收录 [OpenCorvus Harness UI/UX 重构方案：「Corvus Satin · 羽缎瓷感」设计系统与设计稿](../../records/2026-12/2026-12-10-corvus-satin-ui-redesign.md) 配套的交互式设计稿与真实浏览器 Retina（`2x`）渲染视觉稿。

## 交互式高保真设计稿（推荐在浏览器中直接打开体验）

- [design-mockup.html](design-mockup.html)：零外部依赖单文件交互设计稿，支持一键切换 **雾瓷白（Porcelain Mist）/ 曜石黑（Anodized Obsidian）**、**中文 / English**、**设计标注气泡**，并可交互操作 6 大核心页面（点击折叠/展开「灵动编排执行胶囊」、切换右侧配对悬浮工作台 Diff/交付物/子代理视图、切换 8 主题材质预览卡、体验微按压触觉反馈）。

## 高分辨率视觉稿总览（1480×920 @ 2x，经可见 Chrome 窗口实屏目视核验）

1. [01-home-porcelain-light.png](01-home-porcelain-light.png) — 首页与雕塑感主输入仪（雾瓷白 · 中文）：38px 融合常驻轻量化菜单栏、252px 羽缎单轨侧栏、20px 悬浮瓷面、22px 共心主输入仪与 999px 轻盈单行起步胶囊。
2. [02-active-harness-obsidian-dark.png](02-active-harness-obsidian-dark.png) — 活跃多智能体编排与双翼配对悬浮工作台（曜石黑 · 中文）：无框融顶栏、灵动编排执行胶囊（`Builder / Reviewer / Verifier` 并行微胶囊 + 单行齐平来源摘录芯片）、无竖线表格、交付物浮起预览行，以及以 `8px` 通道分离的 `20px` 配对悬浮右侧工作台。
3. [03-active-harness-porcelain-en.png](03-active-harness-porcelain-en.png) — 活跃多智能体编排与双翼配对悬浮工作台（雾瓷白 · English）。
4. [04-missions-porcelain-light.png](04-missions-porcelain-light.png) — 多步任务看板（雾瓷白 · 中文）：18px 无框色调柔井泳道 + 14px 共心任务卡片 + 纤细进度丝带。
5. [05-settings-obsidian-dark.png](05-settings-obsidian-dark.png) — 静谧分组设置与 8 主题材质画廊（曜石黑 · 中文）：圆角方标分类导航、无重框内嵌分组瓷面、8 主题双翼缩略卡与丝滑开关。
6. [06-overlays-porcelain-light.png](06-overlays-porcelain-light.png) — 悬浮命令面板（`Ctrl+K`）与 `Ask me` 权限审批浮卡（雾瓷白 · 中文）：零实时背景模糊、22px/20px 柔和浮影与克制余烬橙风险徽标。
7. [07-design-system-spec.png](07-design-system-spec.png) — 光学材质、共心圆角数学（`R_inner = R_outer - pad`）、低资源渲染预算与可交互控件规范板。

## 真实运行应用实屏验收截图（1440×900 @ 2x，隔离实例 `OPENCORVUS_HOME` 可见 Chromium 窗口人工复核）

以下 18 张截图截取自真实编译并运行在本地隔离实例上的 OpenCorvus 应用（已通过 `check:css-tokens`、`check:i18n`、`typecheck` 与 `build` / `check:renderer-surface` 全量静态与构建门禁，并历经多轮真实画面审阅与像素级返工）：

1. [live-01-home-porcelain-light.png](live-01-home-porcelain-light.png) — 真实首页（雾瓷白 Porcelain Mist · 中文）：验证 20px 悬浮瓷面、钴蓝轻缎 `新对话` 按钮与纯白浮起激活导航胶囊的层次区分、22px 无内嵌凹影雕塑感主输入仪、纯圆钴蓝发送钮与 999px 真圆端起步建议胶囊。
2. [live-02-paired-dock-light.png](live-02-paired-dock-light.png) — 真实配对双翼悬浮右侧工作台（雾瓷白）：验证主画布与右侧工作台（文件树 Explorer）之间 `8px` `--chrome` 呼吸通道与各自独立 `20px` 圆角瓷面，无旧式硬竖线切割感。
3. [live-03-settings-providers-light.png](live-03-settings-providers-light.png) — 真实设置页与服务商页（雾瓷白）：验证 20px 浮起设置内容面、无重复外框套娃的服务商列表、丝滑开关与分段控件。
4. [live-04-mission-dialog-light.png](live-04-mission-dialog-light.png) — 真实多步任务看板与新建任务弹窗（雾瓷白）：验证 18px 无框柔井泳道、20px 对话框与柔井内部高对比度共心分段控件（`工作类型`）。
5. [live-05-settings-appearance-dark.png](live-05-settings-appearance-dark.png) — 真实外观设置与 8 主题预览画廊（曜石缎黑 Anodized Obsidian）：验证深色瓷缎平面阶梯、顶部 1px 镜面高光唇边、8 主题双翼缩略卡及深色共心控件对比度。
6. [live-06-paired-dock-obsidian-dark.png](live-06-paired-dock-obsidian-dark.png) — 真实深色配对双翼悬浮工作台（曜石缎黑）：验证深色双翼悬浮瓷面、钴蓝强调色与高可读性代码/文件浏览器表面。
7. [live-07-multiagent-chat-subagent-dock-light.png](live-07-multiagent-chat-subagent-dock-light.png) — 真实多智能体并行编排主画布 + 子代理导轨提示 + 右侧 Subagents 列表（雾瓷白）：验证 3 张 `14px` 羽缎瓷面 `SubagentProgressCard`（含 `Open ↗` 胶囊与 `2/3` 进度条）、左侧 `ConversationAgentRail` 悬停浮卡、配对右侧 `Agents` 浮起选中标签与羽缎子代理清单卡。
8. [live-08-right-dock-multitab-hud-light.png](live-08-right-dock-multitab-hud-light.png) — 真实多标签右侧工作台 + 展开执行胶囊 + 零模糊 Floating Status HUD 诊断弹层（雾瓷白）：验证展开态 `2 actions` 内缩柔和导轨线、多标签不裁切阴影的 `Review` 悬浮选中胶囊，以及零 `backdrop-filter: blur` 的 `18px → 14px → 10px` 共心 KV Cache 诊断弹层（模型名优雅省略号截断且右下角清晰避让画布圆角）。
9. [live-09-settings-about-feedback-light.png](live-09-settings-about-feedback-light.png) — 真实设置 · 关于页与提示横幅（雾瓷白）：验证 `.oc-feedback` 移除左侧粗弧线后的柔和圆角纯色边线，以及右下角 Floating HUD 胶囊的合理留白。
10. [live-10-squad-installed-clean-light.png](live-10-squad-installed-clean-light.png) — 真实已安装专家团列表（雾瓷白）：验证清除 `.s-group-body` 残留外投影后的单层纯净瓷缎列表卡片与状态徽标。
11. [live-11-composer-model-popover-light.png](live-11-composer-model-popover-light.png) — 真实主输入仪模型选择弹层（雾瓷白）：验证顶部搜索区、分组计数胶囊与底部 `Configure Provider...` 按钮的内边距与底角共心对齐。
12. [live-12-multiagent-subagent-dock-obsidian-dark.png](live-12-multiagent-subagent-dock-obsidian-dark.png) — 真实深色多智能体编排与右侧多标签 Subagents 工作台（曜石缎黑）：验证深色模式下 3 张并行子代理卡片、`Agents / Review` 浮起胶囊标签、右侧子代理清单与右下角 KV Status HUD 胶囊的层次与对比度。
13. [live-13-subagent-transcript-loaded-light.png](live-13-subagent-transcript-loaded-light.png) — 真实已加载子代理对话流（雾瓷白）：验证右侧 `Agents` 面板完整渲染 `architect` 子代理的提示词、丸形工具调用胶囊（`Read file Audit floating-status-hud.css`）与含行内代码芯片的正文排版，以及主画布激活态钴蓝 `Open ↗` 按钮。
14. [live-14-side-chat-aligned-light.png](live-14-side-chat-aligned-light.png) — 真实 Side Chat 侧边对话面板（雾瓷白）：验证 `.side-chat-panel > .oc-feedback` 补齐左右留白后与顶栏严格对齐、不再紧贴右侧停靠栏外缘。
15. [live-15-cmdk-concentric-light.png](live-15-cmdk-concentric-light.png) — 真实命令面板 `Ctrl+K`（雾瓷白）：验证 `.cmdk-item` 从 `18px` 胶囊修正为共心 `10px` 超椭圆行并与 `22px` 弹窗严格共心（`22 - 12 = 10px`），快捷键帽对齐利落。
16. [live-16-scheduled-tasks-light.png](live-16-scheduled-tasks-light.png) — 真实定时任务页（雾瓷白）：验证建议卡片日程文案（`Weekdays at 8:00 AM` 等）改为右对齐后的舒展版式与分段筛选胶囊。
17. [live-17-usage-heatmap-dark.png](live-17-usage-heatmap-dark.png) — 真实深色用量仪表盘（曜石缎黑）：验证 `Token activity` 热力图零值格子提亮后的清晰栅格可读性与 `--surface-satin` 顶部高光卡片层次。
18. [live-18-cmdk-launcher-obsidian-dark.png](live-18-cmdk-launcher-obsidian-dark.png) — 真实深色命令面板与右侧空工作台启动器（曜石缎黑）：验证暗色共心 `10px` Spotlight 高亮行与右侧居中羽缎工具启动卡。
