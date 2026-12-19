# OpenCorvus 自进化（RSI）产品概念宣传片方案与交付记录

> 日期：2026-12-20
> 状态：`v5-astra-viral-verified`（已完成中文产品术语全量校准 + 重建 Web UI + 委托 Astra `gpt-6.3-astra` 创作并实拍渲染 v5《第 17 次》更具传播力 50 秒 1080p60 成片，并经主 agent 独立声画验收通过；大体积视频母版留存本地待用户试看决定是否入库）
> 关联规格：[2026-12-19-rsi-right-dock-and-animated-bubbles.md](2026-12-19-rsi-right-dock-and-animated-bubbles.md)、[2026-12-19-rsi-systematic-algorithm-audit-and-docs.md](2026-12-19-rsi-systematic-algorithm-audit-and-docs.md)、[2026-12-20-rsi-panel-plain-minimal-redesign.md](2026-12-20-rsi-panel-plain-minimal-redesign.md)

## Recall

- **用户原始要求**：
  > 做个视频，用类似于产品概念宣传，我们的主打就是RSI，气泡提示和长程任务的进化（例如工作流优化等）。先思考方案
- **四轮迭代演进与关键用户反馈**：
  1. **v1 驳回（90s 双语混切）**：中英混杂、风格不一、堆砌杂乱 → 废弃。
  2. **v2 预审驳回（60s 暗色流程图）**：抽象节点流程缺乏具体场景与吸睛钩子 → 废弃。
  3. **v3 驳回（60s 自绘暗色《第 17 次》）**：叙事方向成立，但界面与真实 Web UI 脱节 → 废弃自绘假界面。
  4. **v4 实拍 Web UI 版（60s）**：100% 实拍真实 OpenCorvus Web UI（素瓷浅色），用户反馈：
     - 「基本复核要求了，让astra复刻一个更可能viral的版本出来」
     - 「把基因组，出厂这些莫名其妙的术语校准到常规中文产品术语」
  5. **v5 术语校准 + Astra 爆款实拍版（当前交付，50s）**：
     - 先在 `packages/overlay/src/i18n/zh-CN.json` 与 `packages/web/src/content/docs/zh-cn/concepts/self-evolution-algorithm.mdx` 全面校准生僻词（`基因组` → `自进化 / 当前项目 / 全局范围 / 可进化配置层`、`出厂基线 / 重置为出厂基线` → `初始版本 / 恢复初始配置`、`消融减法剪枝` → `清理低效技能`、`版本谱系与 Diff` → `版本历史与变更`、`留出集胶囊` → `独立验证样本`、`行为精英` → `历史优选`、`复用 Skill` → `复用技能` 等，残留扫描为 `0`），重建 `packages/overlay/dist-vite`（包含最新 commit `8bf56992a` 极简通俗右侧停靠栏）；
     - 委托 Astra（`gpt-6.3-astra`）独立实拍校准后的最新极简真实 Web UI（含 454 帧数据库实时信号触发的三套主动动态气泡帧、最新「现在可以进化」通俗理由面板、中文「版本变更：初始版本 → dc2608d7」、内置工具保护与下周一单句四步自动交付），制作并渲染更具传播力的 50 秒 1080p60 成片。

---

## 一、中文产品术语校准改动与验证（2026-12-20）

- **修改文件**：
  - `packages/overlay/src/i18n/zh-CN.json`（19 处 RSI 相关生僻术语全部校准为常规中文产品用语）；
  - `packages/web/src/content/docs/zh-cn/concepts/self-evolution-algorithm.mdx`（同步校准文档中面向用户的停靠栏名称、初始版本与可进化配置层用语）。
- **验证结果**：
  - 禁用生僻词正则扫描（`基因组|出厂|消融|胶囊|谱系|正则化|行为精英|快回路`）：`zh-CN.json` 残留 `0` 处；
  - `bun run --cwd packages/overlay check:i18n`：通过（2 语言、5236 键完整对齐）；
  - `bun run --cwd packages/overlay test:unit test/rsi-presentation.test.ts`：通过（5 pass, 0 fail, 21 expect() calls）；
  - `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：通过，产物 `packages/overlay/dist-vite` 已更新；
  - `bun run --cwd packages/web astro check`：通过。

---

## 二、v5 Astra 爆款实拍版（50.00s）核心升级与独立验收

- **交付路径**（本地会话 scratch 目录 `v5_astra_viral/`，未修改仓库任何已跟踪文件）：
  - 成片：`opencorvus-rsi-viral-astra-1080p60.mp4`
  - 高清封面：`opencorvus-rsi-viral-astra-poster.png`
  - 八帧验收总览：`v5_encoded_verify_sheet.png`（及主 agent 独立直抽 6 帧复核图 `independent_verify/independent_6frame.png`）
- **核心传播力（Viral）升级**：
  1. **0.0s 首帧强冲突停滑钩子**：直接切入真实 Web UI 报错特写「发布中断 漏了本地迁移。」+ 周一 / 周三 / 周五凌晨 01:08 逐级加速快剪（`第 7 → 12 → 17 次`）；
  2. **7.5s 骤静反转金句**：`0.708s` 真空骤静 + 深低音落点砸出「你教了它一百遍，它明天还是**第一天上班。**」；
  3. **真实最新极简 Web UI 全程出镜**：通过隔离 SQLite 数据库真实触发（非预览模式）三组主动动画气泡（`技能沉淀` / `优化工作流` / `制作专家团`，共 454 帧实时帧），完整展示最新极简「自进化」停靠栏（「现在可以进化」+ 3 条人话原因 + 4 个单行标签 + 中文「版本变更：初始版本 → dc2608d7」+ 内置系统工具默认受保护 + 恢复入口）；
  4. **下周一反转收官**：下周一仅发出一句「把这周的发布走完。」（标注「本地发布演示」保持严格事实边界），4 步完成配合递增确认音，定格官方矢量乌鸦图标与 `opencorvus.com · github.com/yangheng95/opencorvus`。
- **主 agent 独立技术与视觉复核实测**：
  - 封装体积：`46,126,005 bytes`（约 `46.13 MB`，含 `+faststart`）；
  - 视频流（`ffprobe`）：`H.264 High (yuv420p)`，`1920×1080`，恒定 `60/1 fps`，总计 `3,000` 帧，精确时长 `50.000000s`，码率 `7,380,160 bps`；
  - 音频流（`ffprobe`）：`AAC-LC`，`48,000 Hz`，立体声（`2 ch`），`2,345` 帧；
  - 声学响度（`ffmpeg ebur128`）：综合响度 `-14.4 LUFS`，响度范围 `2.8 LU`，True Peak `-1.5 dBFS`（零削波）；
  - 视觉抽帧人工 `read_file` 复核：完整核查 8 帧总览、封面帧与主 agent 独立抽取的 6 个时间点（`0.50s / 8.60s / 16.50s / 24.50s / 31.50s / 48.00s`），确认界面 100% 为校准后的最新极简 Web UI，零「基因组 / 出厂 / 消融 / 谱系 / Skill 混排」残留，排版锐利零遮挡。
