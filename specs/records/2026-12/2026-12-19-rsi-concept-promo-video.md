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

### 6. v7 全屏实时录屏 + 专家团进阶玩法版（彻底根治 UI 残缺与叙事分层）

- **用户对 v5 的直接反馈**：
  1. 「首页ui是残缺的」——v5 虽然实拍了完整 `2560×1440` 界面，但后期只硬裁了局部错误条/气泡/输入框碎片贴在白底上，裁掉了边框与完整工作台骨架。
  2. 「而且没有把专家团的生成放到视频后面作为进阶玩法」——v5 将三个气泡平铺在前半段，且未展示生成后真实落地的「专属发布专家团」详情页与多角色协同。
  3. 「就不能录制整个UI吗」——要求直接连续录制完整真实的 OpenCorvus Web UI 全貌，绝不拼接裁切碎片。
- **v7 架构与实录实现**（输出目录 `scratch/rsi-concept-video/v7_full_ui_live/`）：
  - **100% 完整全屏实时录屏**：采用 Node.js + 可见 Playwright Chromium（`viewport: 1280×720 @ deviceScaleFactor=1.5 = 原生 1920×1080`）+ CDP `Page.startScreencast` 无损实时帧流，直接录制整个真实 OpenCorvus Web UI 从 `(0,0)` 到 `(1920,1080)` 的连续交互（仅注入非侵入式 `pointer-events: none` 光标指示器，不改动 OpenCorvus DOM 文案，零裁剪、零拼接碎片）。
  - **五幕阶梯式叙事（总时长 `91.150s`）**：
    - `0.00s–14.47s`（Act 1）：完整无残缺的 OpenCorvus 首页（「今天想做点什么？」、顶栏、左侧导航与项目会话树、底部输入框与状态栏全貌入画）→ 实时点击「周一 · 每周发布」→ 实时打字纠正与流式回复 → 切换「周三 · 补丁发布」→ 连续点击「周五 · 第 7 / 12 / 17 次发布」。
    - `14.47s–19.27s`：静音断崖 + 全屏纯字卡「你教了它一百遍，它明天还是第一天上班。」→「OpenCorvus 自进化：让下一次，真的不一样。」
    - `19.27s–41.38s`（Act 2 基础日常闭环）：完整工作台右下角先依次触发数据库驱动的真实动画气泡①「技能沉淀」与气泡②「工作流优化」→ 点击「在停靠栏查看」实时滑开完整三栏「自进化」停靠栏 → 点击「设置」查看「允许内置系统工具参与进化（默认保护）」→ 点击「进化记录」与「查看改动」展开真实中文「版本变更：初始版本 → `ee14240f`」→ 打开「更多操作」悬停「恢复初始配置」。
    - `41.38s–50.63s`（Act 3 第一重爽点）：完整界面进入「下周一 · 每周发布」→ 实时打字发送「把这周的发布走完。」→ 实时流式跑完 4 步（`1. 本地迁移 → 2. 版本构建 → 3. 版本校验 → 4. 发布包交付 release/2.4.0/index.js`，顶部细条标明 `下周一 · 本地发布演示｜这次，只说了一句。`）。
    - `50.63s–85.75s`（Act 4 进阶玩法高潮）：升调转场字卡「进阶玩法 · 不止记住规则，还能自己长出一支专家团。」→ 完整工作台右下角触发真实动画气泡③「制作专家团」→ 在隔离项目库激活并通过 `ExpertSquadRegistry` 实时桥接中文 `evolved/release-ops-squad`（「专属发布专家团」）→ 右侧「自进化 → 技能与团队」展示 `pre-release-migration` 与「专属发布专家团（3 位成员 · 1 条流程）」→ 点击「前往专家团目录」进入完整真实「已安装专家团」页面 → 选中「专属发布专家团」→ 点击「成员与能力」展示 `前置迁移守卫` / `构建专家` / `验收专家` 三位成员 → 点击「设为项目默认专家团」实时显示「已更新项目默认专家团」与 `项目默认` / `当前生效能力` → 点击「返回应用」回到完整对话工作台发送「执行 v2.5 完整发布与安全验收。」，实时流式完成三角色协同交付（`release/2.5.0/index.js`）。
    - `85.75s–91.15s`（Act 5）：终局金句「从记住一件事，到长出一支团队。／终于，周一不用从头教了。」+ 官方 OpenCorvus 乌鸦徽标与官网/GitHub 收尾。
- **交付产物与独立实测验证**：
  - 成片：`scratch/rsi-concept-video/v7_full_ui_live/opencorvus-rsi-full-ui-v7-1080p60.mp4`
  - 封面：`scratch/rsi-concept-video/v7_full_ui_live/opencorvus-rsi-full-ui-v7-poster.png`
  - 12 帧成片直抽核验图：`scratch/rsi-concept-video/v7_full_ui_live/v7_encoded_verify_sheet.png`
  - `ffprobe` 实测：`H.264 High`、`1920×1080`、`yuv420p`、`BT.709`、恒定 `60/1 fps`（`5,469` 帧）、时长 `91.150s`、`10,270,825` 字节（约 `10.27 MB`，`+faststart`）；音频 `AAC-LC` `48,000 Hz` 立体声。
  - `ffmpeg ebur128` 实测：Integrated `-13.2 LUFS`，LRA `3.4 LU`，True Peak `-0.4 dBFS`（零削波）。
  - 视觉人工 `read_file` 复核：完整核查 12 帧总览与关键全分辨率证明帧（完整首页、气泡①②③、完整三栏 Diff、下周一 4 步、已安装专家团「成员与能力」与「已更新项目默认专家团」、多角色协同交付），确认全片 100% 完整 UI 无残缺、零淘汰术语、专家团进阶玩法置于后半段高潮。
- **技术发现（顺带记录）**：在 Windows 上若使用 `subst` 虚拟盘运行隔离服务，`packages/opencorvus/src/expert-squad/registry.ts` 中 `isImmutableSnapshotRoot()` 对 `snapshotsRoot` 未做 `Filesystem.normalizePath` 会在 `subst` 盘与真实 `C:` 路径比较时误判为非快照目录；本录制改用真实短临时路径（`%TEMP%\ocv7-*`）避免 `subst` 冲突并在结束后自动清理隔离目录与进程，未改动仓库代码。

### 7. v8 傻瓜式一键确认 + 130 BPM 科技动感电子配乐 + 完整 Logo 校准版

- **用户对 v7 的三项直接反馈与根因修复**：
  1. **「而且logo都不全」**——根因是 v7 `record_live_ui.mjs` 在 `512×512` 视口截取 `width="1000" height="1000"` 的 `favicon.svg`，导致 `crow.png` 只截到左上四分之一翅膀并带滚动条。v8 改用经 `read_file` 目视验真的完整透明 `2000×2000` 官方乌鸦 PNG，并在渲染后专门生成 2×2 高清 Logo 核验图（`v8_logo_audit_sheet.png`）逐卡复核全部 4 张含 Logo 画面（顶角标、转向卡、进阶卡、品牌收尾卡），确认双翼、尾羽、头部与眼神 100% 完整无裁切。
  2. **「进化的操作应该是傻瓜式的，一般只需要点击确认就完了，你这个视频操作太复杂了。」**——砍掉 v7 长达 `91.15s` 的十余次后台设置/历史/Diff/多级目录点击，适配最新极简一键「确认进化」右侧停靠栏，全片压缩至 **`53.28s`** 且全流程只保留两次「弹气泡 → 一键点确认」：
     - `0.00s–11.20s`：完整无裁切 OpenCorvus 首页 → 周一报错纠正 → 周三与周五第 7 / 12 / 17 次加速蒙太奇；
     - `11.20s–15.60s`：真空静音断崖 +「你教了它一百遍，它明天还是第一天上班。」→ 完整官方 Logo + `OpenCorvus 自进化`「点一下，以后都记住。」；
     - `15.60s–28.52s`（基础一键进化）：完整工作台右下角滑出「技能」气泡 → 鼠标一键点击 **`确认整理`** → 直接展示新版极简右侧停靠栏（`已学会的能力：pre-release-migration` + `当前生效` + `回退到上一版`）→ 下周一一句「把这周的发布走完。」4 步流式一次完成；
     - `28.52s–47.78s`（后置进阶玩法高潮）：转场卡「进阶玩法 · 不止记住规则，还能一键长出一支专家团。」→ 完整工作台右下角滑出「专家团」气泡 → 鼠标一键点击 **`确认检查`** → 直接亮相已自动生效的「已安装专家团 → 专属发布专家团（`项目默认`）」`成员与能力`页（`前置迁移守卫` / `构建专家` / `验收专家` 均显示 `当前生效能力`）→ 返回完整对话，三专家协同流式交付 `v2.5.0`；
     - `47.78s–53.28s`：「从记住一件事，到长出一支团队。／终于，周一不用从头教了。」+ 完整官方乌鸦 Logo 与官网/GitHub 收尾。
  3. **「音乐不是科技动感风格」**——全面重写配乐引擎为 **130 BPM 现代科技电子（Future-Tech / Cyber-Clean）风格**：Four-on-the-floor 扎实电子底鼓 + 拍 2/4 立体声拍手军鼓 + 16 分音符金属踩镲与开镲律动 + 真实侧链（Sidechain）泵浦过滤锯齿电音贝斯 + 附点八分（3/16）立体声 Ping-Pong 延迟科技 FM/Saw 分解琶音 + 升噪扫频 Riser + 真空静音断崖与 Sub-Boom 重击 + 第三幕「进阶玩法」`+2` 半音高能 Supersaw 副歌高潮 + 气泡/一键确认清脆电子拟音。
- **交付产物与独立实测验证**（输出目录 `scratch/rsi-concept-video/v8_foolproof_tech/`）：
  - 成片：`opencorvus-rsi-v8-tech-oneclick-1080p60.mp4`
  - 封面：`opencorvus-rsi-v8-poster.png`
  - 12 帧成片直抽总览：`v8_encoded_verify_sheet.png`
  - 4 帧高清 Logo 专项核验图：`v8_logo_audit_sheet.png`
  - `ffprobe` 实测：`H.264 High`、`1920×1080`、`yuv420p`、`BT.709`、恒定 `60/1 fps`（`3,197` 帧）、时长 `53.283s`、`5,488,249` 字节（约 `5.49 MB`，`+faststart`）；音频 `AAC-LC` `48,000 Hz` 立体声。
  - `ffmpeg ebur128` 实测：Integrated `-12.8 LUFS`，LRA `2.5 LU`，True Peak `-1.7 dBFS`（零削波）。
