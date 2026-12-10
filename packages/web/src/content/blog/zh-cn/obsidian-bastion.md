---
title: "我们让 OpenCorvus 从零做一款可破坏地形塔防游戏：它顺手把我们的 Harness 压出了 6 批底层升级"
description: "一次在 GPT-6.2 Sol 上开发零依赖弹道电网游戏《黑曜防线》的完整工程实录：看真实长程负载如何暴露出 5 路 Worker 连坐中止、KV 缓存归零与同目录并发踩踏，进而推动 6 批框架核心修复并交付 116 KB 在线即玩游戏。"
locale: "zh-cn"
key: "obsidian-bastion"
category: "cases"
order: 1
eyebrow: "工程 · 框架压测进化实录"
publishedAt: "2026 年 12 月 10 日"
readingTime: "约 9 分钟阅读"
featured: false
editorial: true
heroImage: "/media/showcase/case-obsidian-bastion-combat.png"
heroAlt: "《黑曜防线：弹道堡垒》断桥河湾实机战斗画面：金色多跳电网连线、迫击炮抛物线、熔岩双桥与底部 9 格建造栏"
heroCaption: "最终交付的 116 KB 零外部依赖在线可玩版本：实时 41/60 MW 电网拓扑、重力抛物线弹道、可炸毁桥梁改道与 39/39 确定性仿真单测。"
primaryHref: "/games/obsidian-bastion/"
primaryLabel: "立即在线试玩《黑曜防线》"
caseHref: "/zh-cn/cases/obsidian-bastion/"
caseLabel: "查看架构拆解与 39 项单测档案"
ctaKicker: "直接试玩游戏，或查阅一手工程档案"
ctaText: "点击即可在浏览器 60fps 畅玩 116 KB 零依赖版《黑曜防线》，或完整审阅 39 项确定性仿真单测与 6 批 Harness 升级提交。"
---

想真正检验一个多 Agent 编程框架到底靠不靠谱，别拿二十行算法题糊弄它——交给它一个包含耦合弹道物理、电网拓扑图、确定性仿真、程序化合成音频与 6 大手写关卡的完整游戏工程，再加一条硬规矩：**禁用任何第三方运行时库。**

这就是我们下发给 OpenCorvus（运行 **`openai/gpt-6.2-sol`**，使用 **`builtin/advanced`** 多专家工程流）的真实委托：

> **在零外部依赖、纯 TypeScript + Canvas2D + Web Audio 条件下，从零打造《黑曜防线：弹道堡垒（Obsidian Bastion）》：重力抛物线弹道、裂岩爆破与炸桥实时流场改道、60 MW 多跳电网拓扑、6 大手写战役、3 名多阶段 Boss、带 UTF-8 分享码的实时地图编辑器、中英双语界面，以及全套确定性仿真单元测试。**

故事的结局，你现在点开浏览器就能直接玩到：一个仅 **116 KB** 的纯静态 Web 游戏（`25` 个源码文件、`3,509` 行代码），由 **39 / 39 项确定性单测（2,053 次断言）** 全绿护航。

但比成品更值钱的，是中间那段“翻车又自救”的真实过程。在长达数小时的真实工程负载下，《黑曜防线》不只考验了 GPT-6.2 Sol 的代码能力，更像一台高精度测功机，把 OpenCorvus Harness 底座里隐藏极深的六类底层短板直接震了出来。

## 第一幕：为什么“实现工程师”被反复叫进场？

任务前期，`builtin/advanced` 专家团按部就班地拆解了架构契约：仿真内核、弹道与地形引擎、多跳电网拓扑、Canvas2D 渲染器、Web Audio 合成器与 6 关战役蓝图。

可当我们打开实时工作台观察进度时，一眼就发现了异常：**`implementation-engineer` 被频繁重复派发，部分后台 Worker 干到一半突然中止，Token 消耗速度明显快于有效代码产出。**

顺着工作台现象深挖到底层 SQLite 事件日志与原始模型请求载荷，我们揪出了藏在同一个表象背后的**四个真实框架根因**：

1. **后台 Worker 连坐中止**：编排器单次唤醒周期的 Abort 信号意外波及了已分离的后台并行 Worker，导致正在正常写代码的专家会话中途被“误杀”。
2. **Key-Value（KV，键值）提示词缓存命中率归零**：压缩提示词与编排器系统前缀里混入了动态变化字段，再加上 OpenAI / GPT-6.x 链路缺失 `promptCacheKey` 透传，导致长任务几乎每一轮都在反复支付冷启动 Prefill 成本。
3. **多 Worker 同目录并发踩踏**：编排器在同一仓库目录同时派发多个具备写权限的工程师，缺少 `managed_worktree` 工作树隔离护栏，彼此覆盖中间产物并触发无效返工。
4. **协调带宽税与内部交接噪音泄漏**：编排器把动辄数千字节的 Worker 完整轨迹原文反复读回主上下文，既触发了同源压缩死循环，又把内部交接摘要直接暴露在了用户主对话界面上。

<figure class="story-fig">
  <img src="/media/showcase/case-obsidian-bastion-workbench-zh.png" alt="OpenCorvus 暗色工作台展示 GPT-6.2 Sol 驱动的黑曜防线工程任务编排轨迹" />
  <figcaption>《黑曜防线》压测期间的 OpenCorvus 实时工作台：正是顺着这份真实的执行轨迹与 SQLite 记录，我们逐一锁定了重复派发与缓存失效的底层根因。</figcaption>
</figure>

## 第二幕：直面差距——对标 Claude Code、Codex 与 DeepSeek Harness 连续落 6 批修复

面对这些问题，给游戏提示词打个临时补丁是最偷懒、也最不负责任的做法。我们当场按停宣发，把 OpenCorvus Harness 拉出来，与 **Claude Code**、**OpenAI Codex** 和 **DeepSeek Harness** 在缓存机制、断流恢复、并发隔离、上下文治理、生命周期扩展和沙箱安全六个维度做了一次不留情面的逐项“辣评”与深度对标。

随后，我们把这份差距清单里的每一项核心短板，逐一落地成了 `main` 分支上连续 **6 批真实可验证的工程提交**（全部通过聚焦单测、全仓 `8/8` 包类型检查、API 路由校验与模块拓扑校验）：

- **有界投影与纯净用户界面（`7ecb29dac`、`32373766a`）**：为编排器投影引用加上硬上限，彻底终结同源上下文压缩死循环；将内部压缩交接记录折叠退出主对话流，并去重重复构建轮询事件。
- **后台 Worker 隔离与 KV 前缀保活（`878744c42`）**：将分离的后台 Worker 彻底隔离出单次唤醒中止信号，同时固化压缩与编排器静态前缀，让长程任务的 Prompt Cache 重新真正生效。
- **半截流断点续跑、Worktree 护栏、精简摘要、Hooks 与操作系统沙箱（`37ac8f778`、`f4c0f2cf6`）**：
  - 实现半截流工具调用的持久化封存与瞬断自动续跑（`allowMidStreamToolContinuation`），不再因为一次流式抖动直接抛 `ProcessorUnsafeRetryError` 中断。
  - 在多 Worker 并发写同仓时强制启用 `managed_worktree` 隔离护栏，杜绝专家互相覆盖代码。
  - 为 `read_agent_message` 引入精简 `mode: "digest" | "reads_only"` 与 4 级优先级压缩展开，大幅砍掉协调上下文开销。
  - 落地声明式生命周期 Hooks（`PreToolUse`、`PostToolUse`、`SubagentStop`、`Notification`）与跨平台操作系统（OS，Operating System）沙箱校验（`opencorvus sandbox check`）。
- **上下文诊断、轮次回溯、持久 Shell 环境与双向 `MEMORY.md`（`43c176afb`、`7aafa95d6`）**：
  - 修复 OpenAI / Azure / OpenCorvus 全链路 `promptCacheKey`（完整覆盖 GPT-6.x）。
  - 新增 `opencorvus session context` 上下文构成诊断与 `opencorvus session rewind --fork` 轮次级回溯分叉。
  - 将 `Sandbox.assertFileWriteAllowed` 统一接入全部文件写入/编辑/补丁工具，支持可选 `persist_env` 会话环境持久化，并打通 `.opencorvus/MEMORY.md` 工作区记忆双向读写。

## 第三幕：脱胎换骨之后，这 116 KB 里到底装了什么？

底座补齐之后，《黑曜防线》也以极高的工程完成度收敛成了一款零外部依赖、手感扎实的战术策略游戏：

- **可改写战局的真实地形与物理**：在《断桥河湾》，一颗地震炸药或集火迫击炮炸塌熔岩桥后，整波敌军会立刻重算多源流场改道——被迫钻进你布置在高地的迫击炮交叉火力网（高地 `+20%` 射程，弹坑减速 `25%`）。
- **会“停电”的活电网**：初始 `60 MW` 电力通过金色连线跨峡谷传递；你需要用中继塔织网、抢占 `+40 MW` 地热反应堆，并在破坏者与铁巨像突袭关键节点前做好环网冗余，关键时刻拉起 `+45%` 射速的电网超载。
- **6 关战役、3 大 Boss 与实时地图编辑器**：从余烬玄武岩、熔岩裂谷一路打到冰火断层，终局第 6 关《黑曜要塞》需要守住中央地热枢纽抵御四向围攻与利维坦 Boss；内置地图编辑器支持实时连通性校验与紧凑 UTF-8 分享码导入导出。

<figure class="story-fig">
  <img src="/media/showcase/case-obsidian-bastion-citadel.png" alt="第 6 关黑曜要塞四向围攻实机画面与地热核心防线" />
  <figcaption>第 6 关《黑曜要塞》：围绕中央地热核心展开四向立体防御。全游戏音效与动态配乐全部由 Web Audio 实时合成，整个打包产物仅 116 KB。</figcaption>
</figure>

在把 `/games/obsidian-bastion/` 正式挂上官网前，我们重跑了全部 **39 项确定性仿真单测（2,053 次断言）**，覆盖重力弹道、地形爆破、电网断路、冰冻脆化连携、3 Boss 阶段转换、UTF-8 地图编解码与同种子回放一致性；并在 `1440×900` 真实可见桌面浏览器里逐页走查，把地图编辑器调优到零裁剪一屏完整呈现。

## 这场实验给我们的真正启发

短平快的基准题只会放大模型的单轮聪明劲；唯有真正复杂的长程有状态任务——无论是自述并独立同行审稿一篇 19 页系统论文，还是从零写出可玩且可确定性验证的战略游戏——才会逼出底层 Harness 的真功夫：中止边界、前缀缓存纪律、工作树并发隔离、半截流断点续跑，以及对每一步状态的透明可观测性。

每当 OpenCorvus 挑战一个足够难的真实任务，我们不把中途的摩擦藏进剪辑室。我们把底层修扎实，把单测补齐全，然后把真正可打开、可点击、可玩到的成品直接放到官网上，交给你亲自检验。
