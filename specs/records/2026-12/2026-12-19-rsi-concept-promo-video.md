# OpenCorvus 自进化（RSI）产品概念宣传片方案与交付记录

> 日期：2026-12-20
> 状态：`v4-real-webui-rendered-and-verified`（已完成 v4 100% 基于真实 OpenCorvus Web UI 实拍的 60 秒 1080p60 成片与声画验收待用户试看；大体积视频母版待用户认可后再决定是否合入仓库或发布）
> 关联规格：[2026-12-19-rsi-right-dock-and-animated-bubbles.md](2026-12-19-rsi-right-dock-and-animated-bubbles.md)、[2026-12-19-rsi-systematic-algorithm-audit-and-docs.md](2026-12-19-rsi-systematic-algorithm-audit-and-docs.md)

## Recall

- **用户原始要求**：
  > 做个视频，用类似于产品概念宣传，我们的主打就是RSI，气泡提示和长程任务的进化（例如工作流优化等）。先思考方案
- **迭代演进与三轮关键用户纠偏**：
  1. **v1 驳回（90 秒黑白混切双语版）**：用户指出「中英混杂，风格不同，乱七八糟」——废弃。
  2. **v2 预审驳回（60 秒纯中文暗色流程图版）**：用户指出「开始还是毫无意义，毫无场景，毫无吸睛点」——废弃抽象节点流程图。
  3. **v3 驳回（60 秒自绘暗色界面《第 17 次》版）**：用户认可《第 17 次》叙事与纯拟音配乐方向，但指出「你这个跟UI界面完全没有关系，你做的这些东西应该基于WEBUI做」——彻底摒弃自绘假界面。
  4. **v4 实拍 Web UI 版（当前交付）**：启动真实隔离 OpenCorvus 服务（`http://127.0.0.1:<port>/ui`），按真实时间线创建中文发版会话、触发真实自进化演化并生成真实 Git Diff，以 `1280×720 @ 2×`（`2560×1440` Retina）直接从运行中的 **真实 OpenCorvus Web UI** 实拍全套界面与 3 组实时动态气泡序列帧（`RsiEvolutionBubbleHost` + `RsiRightDock`），再在统一素瓷浅色影棚中做 60fps 电影推拉运镜与帧同步拟音配乐合成。
- **硬约束与事实边界**：
  - 全片所有产品画面均为真实 OpenCorvus Web UI 实拍像素（含真实左侧边栏、真实对话流、真实右下角动态气泡、真实右侧自进化停靠栏、真实 Git Diff）；
  - 全片统一 OpenCorvus 默认素瓷浅色视觉语言（`0:00 → 1:00` 零黑白跳切）与纯简体中文；
  - 全部声明 100% 对齐当前源码与官网公开文档；用户试看确认前不将大体积 MP4 推送入库。

---

## 一、v4 真实 Web UI 实拍片冻结 Brief 与 Claim Ledger（事实核对台账）

- **片名与核心定位**：《第 17 次（真实 Web UI 概念片）》——OpenCorvus RSI（Recursive Self-Improvement，递归自进化）原生自进化工作台产品概念发布片
- **输出规格**：`1920×1080`，`60fps`，`60.00s`（3,600 帧），H.264（`yuv420p`），48kHz 立体声 AAC，流媒体响度规范（实测 `-14.5 LUFS` / `-1.3 dBFS` True Peak）
- **行动号召（CTA）**：`opencorvus.com` · `github.com/yangheng95/opencorvus`

| 编号 | 真实 Web UI 实拍画面与声明 | 真实源码/界面依据 |
| --- | --- | --- |
| C01 | 真实 OpenCorvus Web UI 左侧边栏与项目会话流（`版本发布平台`），按时间顺序呈现周一、周三、周四、周五重复踩坑与下周一自动交付 | `WorkLedger.tsx`、`ProjectLedgerGroup.tsx`、`POST /coding/work/session` |
| C02 | 真实右侧专属停靠栏 `RsiRightDock`（`自进化与基因组`）：展示资源授权开关、模型能力建议与「`bash`、`read` 和 `edit` 等内置工具的提示词默认受保护」、当前生效 Git 版本 `d2fc311f` | `RsiRightDock.tsx`、`RsiGenomePanel.tsx`、`operator-policy.ts` |
| C03 | 真实右下角工作时主动气泡 `RsiEvolutionBubbleHost` 三套实拍动画序列帧：`技能沉淀 (orbit-crystal)`、`工作流优化 (workflow-stream)`、`制作专家团 (squad-constellation)`，点击「在停靠栏查看」直达右侧停靠栏 | `RsiEvolutionBubbleHost.tsx`、`rsi-proactive-bubbles.ts` |
| C04 | 真实右侧停靠栏展开 `Git Diff: 出厂基线 → d2fc311f`，清晰展示沉淀的专属发布专家团与前置本地迁移校验规则，支持完整版本化审计与一键回退 | `RsiLineageView.tsx`、`genome-repo.ts`、`revert.ts` |
| C05 | 进化生效后的下周一会话仅需一句话「把这周的发布走完。」，由专属发布专家团与前置迁移技能全自动 0 打断完成交付 | `effective-genome.ts`、`session-pin.ts`、`expert-squad-bridge.ts` |

---

## 二、五幕真实 Web UI 运镜与声画时间轴（0.00s – 60.00s）

| 幕次 | 时间范围 | 帧范围 (60fps) | 真实 Web UI 实拍素材与电影运镜 | 声效与配乐节奏 |
| --- | --- | --- | --- | --- |
| **Act 1 · 第 17 次（真实 Web UI 鬼打墙）** | `0.00s – 13.00s` | `0 – 779` | `0–3.55s` 实拍 `01_mon_chat.png`（`周一 · 23:14`），镜头从全窗推近至真实对话流与「好的，我完全记住了！」；`3.55–6.80s` 闪切实拍 `02_wed_chat.png`（`周三 · 19:40` · `第 2 次重复犯错`）；`6.80–9.20s` 闪切实拍 `03_fri_17th.png`（`周五 · 01:08` · 飙升至 `第 17 次重复犯错`）；`9.20–13.00s` 素瓷影棚骤静大字：「你调教了它一百天，它每天还是第一天上班。」 | 深夜低频底噪 + 机械键盘拟音 + 轻脆 AI 气泡音 + 报错重击 → `9.10s` 真空骤静 → `9.20s` 深低音落点 |
| **Act 2 · 原生自进化与右侧停靠栏全景** | `13.00s – 21.50s` | `780 – 1289` | `13.0–16.0s` 素瓷转场「OpenCorvus · 原生自进化工作台 / 现在，它会自己进化。」；`16.0–21.5s` 推入实拍 `07_dock_governance.png`，右侧完整展示真实 `RsiRightDock`（资源授权、内置工具默认受保护、当前生效 Git 版本 `d2fc311f`），左上角素瓷卡片零遮挡点题。 | Dmaj7 温暖氛围和弦渐起 + 停靠栏滑入微风声 |
| **Act 3 · 三套真实动态气泡 + 停靠栏真实 Git Diff** | `21.50s – 39.50s` | `1290 – 2369` | `21.5–33.8s` 从完整工作台平滑推进至 `1.84×` Retina 微距，依次实帧播放 3 套各 20 帧真实 `RsiEvolutionBubbleHost` 动画气泡序列（`技能沉淀` → `工作流优化` → `制作专家团`）；`32.6s` 光标精准落于气泡真实按钮「在停靠栏查看」并触发翡翠涟漪；`33.8–39.5s` 切换实拍 `08_dock_lineage_diff.png`，右侧无遮挡完整呈现展开的真实 `Git Diff: 出厂基线 → d2fc311f`。 | 三枚递增玻璃水滴提示音（`21.60s / 25.58s / 29.58s`）+ 精准点击音（`32.60s`）+ 停靠栏展开风声与和弦共鸣 |
| **Act 4 · 下周一 14:02 真实 Web UI 放手交付** | `39.50s – 53.20s` | `2370 – 3191` | `39.5–49.0s` 镜像切回实拍 `09_next_mon_hands_off.png`（`下周一 · 14:02`），镜头聚焦真实对话框中唯一一句「把这周的发布走完。」与 4 步绿灯自动交付记录（`0 次人工打断 · 0 次返工`），翡翠高亮依次扫过 4 步；`49.0–53.2s` 素瓷收束大字：「算法全透明 · 完整版本化 · 随时一键回退 / 不是换一个更聪明的模型，而是让你的 AI，真正跟着你长大。」 | 轻松短句敲击音 + 4 声递增温润马林巴确认音（`42.10s / 43.60s / 45.00s / 46.40s`） |
| **Act 5 · 素瓷品牌定格** | `53.20s – 60.00s` | `3192 – 3599` | 统一素瓷白底影棚，官方深墨矢量乌鸦图标与 `OpenCorvus` 字标严格水平居中定格，下方呈现「会进化的 AI 工作台。」与 `opencorvus.com · github.com/yangheng95/opencorvus`。 | 澄澈 Dmaj9 终结和弦与微光余韵淡出至静默 |

---

## 三、v4 真实 Web UI 采集与成片验收证据（2026-12-20）

- **真实 Web UI 实拍与合成管线**（会话 scratch 目录，未污染仓库）：
  - 实时采集脚本：`capture_real_webui.mjs`（启动隔离 `bun run packages/opencorvus/src/index.ts serve`，调用真实 `/coding/work/session`、`/global/rsi/evolve` 与 `/global/rsi/rollback`，经 Playwright `1280×720 @ deviceScaleFactor: 2` 实拍 `2560×1440` 静态图与 60 帧真实气泡 CSS 动画帧）；
  - 运镜合成引擎：`cinema_v4_webui.html` + `render_v4.mjs`（4 路并行渲染 3,600 帧直连 `ffmpeg libx264 -crf 15 -pix_fmt yuv420p`）；
  - 帧同步音频引擎：`synth_audio_v4.py`（48kHz 立体声物理拟音与环境乐谱 + `ffmpeg loudnorm` 母带处理）。
- **母版流信息（`ffprobe` 实测）**：
  - 成片文件：`opencorvus-rsi-webui-17th-time-1080p60.mp4`
  - 封装大小：`24,287,750 bytes`（约 `23.16 MB`，含 `+faststart`）
  - 视频流：`H.264 (yuv420p)`，`1920×1080`，`60/1 fps`，总计 `3,600` 帧，精确时长 `60.000000s`，码率 `3,238,366 bps`
  - 音频流：`AAC`，`48,000 Hz`，立体声（`2 ch`）
- **声学响度验收（`ffmpeg ebur128` 实测）**：
  - 综合响度（Integrated Loudness）：`-14.5 LUFS`，响度范围（LRA）：`3.5 LU`
  - 真实峰值（True Peak）：`-1.3 dBFS`（零削波）
- **视觉人工复核**：
  - 全套 9 组原始 `2560×1440` 真实 Web UI 实拍素材均逐张 `read_file` 复核（确认时间线递增、无加载占位、无误弹 toast）；
  - 10 格分镜初审后完成 4 处构图精修（右侧停靠栏与 Git Diff 镜头右置避让、左上角素瓷柔和雾层、顶部时间戳留白、安全策略高亮精准对齐卡片边框）；
  - 编码 MP4 混流后直接抽帧拼合 `v4_encoded_verify_sheet.png` 并经 `read_file` 逐格复核确认清晰无瑕疵。
- **交付状态**：成片、封面图与 10 格高清分镜图存放于本地会话 scratch 目录供用户试看；用户认可后再决定是否合入仓库官网媒体目录。
