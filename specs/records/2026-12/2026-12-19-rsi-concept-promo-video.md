# OpenCorvus 自进化（RSI）产品概念宣传片方案与交付记录

> 日期：2026-12-19
> 状态：`rendered-and-verified`（已交付本地 1080p60 母版供用户试看，大体积视频成片待用户认可后再决定是否纳入官网或入库）
> 关联规格：[2026-12-19-rsi-right-dock-and-animated-bubbles.md](2026-12-19-rsi-right-dock-and-animated-bubbles.md)、[2026-12-19-rsi-systematic-algorithm-audit-and-docs.md](2026-12-19-rsi-systematic-algorithm-audit-and-docs.md)

## Recall

- **用户原始要求**：
  > 做个视频，用类似于产品概念宣传，我们的主打就是RSI，气泡提示和长程任务的进化（例如工作流优化等）。先思考方案
- **用户已确认的三项核心创作决策**：
  1. **声音与语言**：纯氛围音乐 + 电影感微音效 + 动态大字（无旁白 Apple / Linear 概念片风格，中英通用）；
  2. **目标时长与节奏**：约 90 秒完整概念宣传版（六幕完整起承转合，兼顾交互爽感与算法信任感）；
  3. **画幅与色调**：16:9 横屏 `1920×1080 @ 60fps`，暗调痛点转瓷感亮调工作台（黑白双调电影对比）。
- **硬约束与历史教训吸收**：
  - 汲取 V5R 验收标准：开场 3 秒直击痛点（无冗长 Logo 片头）、每幕聚焦单一因果（静音全可懂）、大字微距（主标题 ≥ 56px、关键 UI 文字 ≥ 32px，绝不堆 12px 缩略整屏）、无大面积静止帧、拒绝廉价高频电子“嘀嘀”声、片尾官方鸟形图标与字标水平绝对对齐并稳定定帧；
  - 汲取 V9/V10 教训：严禁私有抽象隐喻墙，全部画面元素均源自真实 OpenCorvus 产品概念、真实右侧停靠栏、真实四套气泡动效勋章与已落地十阶段公开算法；
  - 严格遵守事实边界：不编造虚假基准百分比，所有技术术语与门限 100% 对齐当前源码与官网文档；用户观看并认可前不推送大体积视频成品。

---

## 一、冻结 Brief 与 Claim Ledger（事实核对台账）

- **定位**：OpenCorvus RSI（Recursive Self-Improvement，递归自进化）产品概念发布片
- **输出规格**：`1920×1080`，`60fps`，`90.00s`（5,400 帧），H.264 High Profile（`yuv420p`），48kHz 立体声 AAC 256kbps，响度 `-16 LUFS` / `-1.5 dBTP`
- **品牌资产**：官方鸟形图标（`packages/web/public/web-app-manifest-512x512.png`）、官方字标（`packages/web/src/assets/logo-light.svg` / `logo-dark.svg`）、Corvus Satin 设计令牌（`packages/overlay/src/styles/tokens/design-language.css`）
- **行动号召（CTA）**：`opencorvus.com` · `github.com/yangheng95/opencorvus`

| 编号 | 画面声明 | 真实源码/文档依据 |
| --- | --- | --- |
| C01 | 仅在长期经验时间窗（默认 24h+、跨 2 个锚定活跃日、跨会话持久信号）成熟后才由 Gateway 中枢梳理，偶发噪声以 `curated_noop` 过滤 | `learning-queue.ts`、`runtime-curator.ts`（72h 指数衰减聚类） |
| C02 | 四大工作场景感知动画气泡：`技能沉淀 (orbit-crystal)`、`优化工作流 (workflow-stream)`、`提炼专家团 (squad-constellation)`、`技能剪枝 (prune-sweep)`，点击直达右侧专属停靠栏并动态避让 | `rsi-proactive-bubbles.ts`、`RsiEvolutionBubbleHost.tsx`、`RsiRightDock.tsx` |
| C03 | 长程任务演化支持沉淀 `skills/<name>/SKILL.md`、优化提示词/钩子、提炼全属性专家团 `expert-squads/<id>/**`，并通过会话固定 `genome_pin` 在后续任务生效 | `effective-genome.ts`、`session-pin.ts`、`expert-squad-bridge.ts` |
| C04 | 不可变安全内核默认保护 `bash`/`read`/`edit` 等内置工具提示词（`allowBuiltinToolEvolution: false`）并禁止 `policy_self_expansion` | `operator-policy.ts`、`factory-assets.ts` |
| C05 | 冻结 A/B 隔离回放（`R = 3 / 5`）、单调零退化（`Δ_f >= 0`）、确定性 Mulberry32（10,000 次）Bootstrap 置信下界与独立 Critic 审查 | `evaluation-plan.ts`、`evaluator.ts`、`generalization.ts` |
| C06 | L2 人工审批、Git 谱系 Diff、双轨运行态健康熔断（连续故障 + `2×M` 滑动窗口）与依赖闭包选择性 `/revert` | `runtime-health.ts`、`genome-repo.ts`、`revert.ts` |

---

## 二、六幕精确分镜与声画时间轴（0.00s – 90.00s）

| 幕次 | 时间范围 | 帧范围 (60fps) | 色调与空间 | 核心视觉事件与动态几何 | 声效与配乐节奏 |
| --- | --- | --- | --- | --- | --- |
| **Act 1 · 失忆循环** | `0.00s – 11.50s` | `0 – 689` | 深曜石暗色 `#090a0d` | 0s 即出现 `Triage → Build → Verify → Release` 节点图。Day 1 `Build` 报错红脉冲 → 人工输入纠正规则 → 绿灯通过；快进 Day 2 / Day 5 同一报错与同一人工提示三次循环闪烁；末段聚焦动态大字「任务越来越长，大多数 AI Agent 却每天都在失忆重来。」 | D 小调低沉脉冲底床 + `2.1s / 4.8s / 6.9s` 三次阻尼低频报错顿挫 |
| **Act 2 · 长期经验去噪** | `11.50s – 24.00s` | `690 – 1439` | 暗色渐亮 → 羽缎瓷白 `#f5f6f8` | 镜头拉升至 24h+ 跨日时间窗（`Day 1 → Day 2 · 17 runs · 2 active days`）。偶发单次噪声淡灰滤除（`curated_noop`）；跨日持久摩擦沿流光贝塞尔弧线汇聚入 **Gateway Hub**；决策触发径向瓷白光波转场，带出「不凭单次波动盲改 · 只沉淀跨日验证的长期经验」与 `OpenCorvus · RSI-Native Harness`。 | 过滤轻响 + `19.5s–23.5s` 清澈上行和弦铺展（大调明亮展开） |
| **Act 3 · 四大感知动画气泡** | `24.00s – 44.00s` | `1440 – 2639` | 羽缎瓷白 `#f5f6f8` | 清爽工作台前景大特写（480px 视觉主角占比），依次以弹性入场 + 顶部扫光展示 4 张真实动效气泡：`技能沉淀 (orbit-crystal)` → `优化工作流 (workflow-stream)` → `提炼专家团 (squad-constellation)` → `技能剪枝 (prune-sweep)`。`40.2s` 矢量光标轻点「提炼专家团」，右侧专属 `RsiRightDock` 丝滑滑出、气泡同步向左优雅避让。 | `25.8s / 29.4s / 33.0s / 36.6s` 四枚互异清透玻璃音阶提示 + `40.4s` 清脆点击与停靠栏丝滑风声 |
| **Act 4 · 长程工作流蜕变** | `44.00s – 64.50s` | `2640 – 3869` | 瓷白 Diff → 双轨暗/亮对比舞台 | `44–51.5s`：展开停靠栏特写统一 Git Diff（沉淀 `skills/release-readiness/SKILL.md` + `expert-squads/daily-release-ops/` DAG，签发 `commit 4f8546ed · Tier 2`）。`51.5–64.5s`：上下双轨对照——上轨 `Before · Day 1` 卡顿折返与重复调用告警；下轨 `After · Day N (genome_pin @ 4f8546ed)` 技能与专家团自动就位，翡翠流光沿 4 节点一次直达 `Verified ✓`。大字「把走过的弯路，进化成下一次长程任务的高速公路。」 | 轻柔 Diff 落行微音 + 下轨 `54.5s / 56.5s / 58.5s / 60.5s` 四步上行澄澈和声验收 |
| **Act 5 · 透明算法与安全护栏** | `64.50s – 79.50s` | `3870 – 4769` | 精密工程曜石暗 `#0a0c10` | 2×2 动态工程仪表矩阵逐格点亮：① 不可变内核锁死 `bash/read/edit` 与策略边界；② 冻结 A/B 回放 + 零退化 `Δ ≥ 0` + Mulberry32 Bootstrap 10,000 次重采样 + Critic 批准；③ L2 Diff 审批与 Git 版本谱系；④ `2×M` 滑动窗口双轨健康熔断与依赖闭包精准 `/revert`。大字「十阶段算法全透明 · 每一代进化皆可审计、可一键回退。」 | 稳定克制科技脉冲 + `66s / 69.2s / 72.4s / 75.6s` 四声沉稳机械锁扣确认音 |
| **Act 6 · 品牌收束 CTA** | `79.50s – 90.00s` | `4770 – 5399` | 极简瓷白 `#fafafa` | 四条长程工作流光轨（代码交付、深度研报、发布运维、数据分析）平滑收束成基因组圆环，定格为绝对居中、统一水平基线的官方鸟形图标 + `OpenCorvus` 字标（零透视畸变，最后 3.5s 稳态定帧），下方清晰呈现「让你的 AI 工作流，从今天起持续进化。」与 `opencorvus.com` · `github.com/yangheng95/opencorvus`。 | 温暖 Dmaj9 终结和弦收敛 + 轻盈晶莹收束尾音自然淡出 |

---

## 三、确定性渲染与验收流程

1. **渲染引擎**：在本地 scratch 目录构建零丢帧 60fps HTML5/CSS/SVG Web Cinema 场景页面（内嵌 `Noto Sans SC`、`DM Sans`、`IBM Plex Mono` 与官方品牌图标）+ Node.js Playwright 并行帧管道直连 `ffmpeg`（`libx264 -preset slow -crf 15 -pix_fmt yuv420p`）；
2. **音频合成**：Python `numpy` + `scipy` 精确按帧时间码合成 48kHz 立体声环境乐谱与交互微音效，经 `ffmpeg loudnorm` 校准至 `-16 LUFS` / `-1.5 dBTP` 并复核无削波；
3. **视觉与技术复核**：每幕自动抽取 5 帧生成 6 张联络表（共 30 帧关键帧），逐张经 `read_file` 人工审图，检查字号、对比度、居中基线、动效清晰度与零遮挡；确认无瑕后交付本地母版 `.mp4` 供用户试看。

---

## 四、成片渲染与技术验收结果（2026-12-19）

- **母版规格（`ffprobe` 实测）**：
  - 视频流：`H.264 (yuv420p)`，`1920×1080`，`60/1 fps`，总计 `5,400` 帧，精确时长 `90.000000s`；
  - 音频流：`AAC`，`48,000 Hz` 立体声（2 ch），`256 kbps`；
  - 封装体积：`18,600,900 bytes`（约 `18.60 MB`，含 `+faststart` 网络秒播优化）；
- **响度与声学验收（`ffmpeg ebur128` 实测）**：
  - 综合响度（Integrated Loudness）：`-16.3 LUFS`；
  - 真实峰值（True Peak）：`-1.5 dBFS`（零削波，无高频刺耳蜂鸣）；
- **视觉复核与两轮精修**：
  - 全片 6 幕 30 帧联络表（`sheet_act1.png`–`sheet_act6.png`）与成片直抽 1080p 帧（Act 1 / Act 3 / Act 4 / Act 6）均已逐张人工 `read_file` 复核；
  - 首轮预审识别并完成 6 处排版/节奏精修（Act 1 节点单行化与报错胶囊/红色弧线间距、Act 2 瓷白转场零空帧衔接、Act 3 四大气泡标题单行去孤字、Act 4 `Before/After` 节点 `✓` 单行化、Act 5 矢量锁图标替换 emoji、Act 6 汇聚与居中基线平滑定格）。
- **交付状态**：成片与封面图存放于本地会话 scratch 目录待用户试看与试听；用户认可后再决定是否合入 `packages/web/public/media/` 并推送。

