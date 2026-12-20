# 官网主页「首屏视频 + 真实成品案例」聚焦改版方案

## Recall

- **用户原始要求**：
  - 「根据这个视频重新做主页。把视频上传到youtube，网站首屏是视频，到下面给案例，弱化技术方案和原理之类的，先思考我要的」
  - 「先上传中文版本，英文版视频后面再做」
- **已验证上游事实**：
  - 中文版 v9 产品宣传片已上传并公开发布至 YouTube：`https://youtu.be/O0Al8Qz6kKs`（Video ID: `O0Al8Qz6kKs`，时长 `1:28`，`Public`，标题「OpenCorvus 自进化：用久了，越用越懂你｜从记住一件事，到长出一支专家团」，含 5 段章节时间戳）。
  - 官网源码位于 `packages/web/`，双语静态首页路由为 `/`（`locale="root"`）与 `/zh-cn/`（`locale="zh-cn"`），共用 `OcLanding.astro`、`OcHeader.astro`、`OcCaseGallery.astro`、`src/content/landing-copy.ts`、`src/content/case-gallery.ts`。
- **全仓搜索与影响面结果**：
  - `OcBlogArticle.astro` 与 `OcSquadCompositions.astro` 复用 `landingCopy[locale].benchmark` 与 `landingCopy[locale].compose`，改版必须完整保留这两个字段不破坏博客与专家团组合页。
  - `OcEmbeddedWorkbench.astro`、`src/content/embedded-webui.ts`、`src/lib/case-gallery-graph.ts` 仅由旧首页直接引用，无其他调用点，可在替换落地时同步删除以保持单一事实源。
  - `src/lib/execution-graph.ts` 与 `src/content/execution-copy.ts` 仍由 `packages/web/script/coordination-artwork.ts` 使用，必须保留。
  - `deploy/racknerd/Caddyfile` 未设置阻止 `youtube-nocookie.com` 的 Content Security Policy（CSP，内容安全策略），嵌入式播放器只需显式配置 `referrerpolicy="strict-origin-when-cross-origin"` 以避免 YouTube Error 153。
  - `specs/current/architecture/public-website.md` 与 `packages/web/README.md` 声明了首页导航与章节结构，需同步更新并运行 `bun run check:architecture-index`。
- **硬约束与验收指标**：
  - 所有官网页面必须严格接入当前界面语言（中文 `/zh-cn/` 全中文，英文 `/` 全英文；英文站视频阶段标注中文原片与后续英文版预告，但全部界面文案、标题、控件、章节和无障碍名称严格为英文）。
  - 严格保留桌面端下载控件（`[data-oc-download]`）的清单绑定、平台自动识别、完整平台下拉菜单和键盘/外部点击关闭行为。
  - 严格遵守 `AGENTS.md` 第四节：不新增/运行任何 UI 自动化测试，改用真实构建/预览服务 + 可见浏览器（Node.js Playwright `headless: false`）逐屏截屏并通过 `read_file` 人工视觉复核（覆盖中文亮/暗主题与英文首屏、视频播放态与章节跳转、3 个案例切换与收尾区）。
  - 通过 `bun run --cwd packages/web check`、`bun run --cwd packages/web build`、`bun run --cwd packages/web test:web`、`bun run check:architecture-index`。

## 一、问题诊断与改版目标

旧官网主页（7 屏）存在明显的「技术白皮书过载」问题：首屏无产品视频，充斥 Ollama/LM Studio/SQLite/Worktree 等底层配置说明与文字密集的假终端卡；中段堆叠模拟假工作台（`OcEmbeddedWorkbench`）、技术三支柱文字墙（`#horizon`）与四列竞品参数横评表（`#why-opencorvus`）；案例区虽拥有三套极高含金量的可交互成品，但被大量 `KV Cache 94.8%`、`Compaction`、`CPCV MR-GOV-01`、`1.78e-15` 等工程日志词掩盖。

本次改版将首页彻底收束为 **3 屏极简产品叙事**，做到「**看视频 10 秒懂价值 → 下滑直接体验真实成品 → 顺手下载试用**」，将所有技术架构、算法细节与评测报告自然沉淀至二级文档与博客页：

1. **第 1 屏（`#download` / `#video`）：视频主角首屏**
   - 紧凑高辨识度抬头：一句与 v9 视频同频的产品主张（「会自己进化的 AI 工作台 / 用久了，越用越懂你。」）+ 一句人话价值说明 + 两个聚焦操作（`下载桌面端` 下拉按钮 + `看真实案例 ↓` / `浏览专家团`）。
   - 居中宽幅 16:9 YouTube 视频舞台（`videoId = "O0Al8Qz6kKs"`）：默认展示随站托管的高清静态封面 `public/media/showcase/home-rsi-video-poster.png` 与居中播放按钮（首屏秒开、零白屏、零前置第三方脚本阻塞），点击后挂载 `https://www.youtube-nocookie.com/embed/O0Al8Qz6kKs?autoplay=1&rel=0&modestbranding=1&start=...`（含 `referrerpolicy="strict-origin-when-cross-origin"`）；视频紧下方配 4 个可点击章节跳转胶囊（`0:00` 痛点、`0:18` 四大进化机制、`0:30` 一键沉淀技能、`0:57` 专家团并行运行），右侧附「在 YouTube 观看 ↗」直链。
2. **第 2 屏（`#gallery`）：去技术术语的真实成品案例画廊**
   - 保留三套公开可交互成品（Meridian 量化终端 + 活公式 Excel + 15 页 PPTX、《黑曜防线》60fps 策略塔防游戏、9,061 条出处可点击交互论文 + 19 页 PDF）。
   - 去掉旧版三栏「隐患/拦截」长文字条、冗长任务委托原文、底层工程遥测列表和静态技术节点图（移除 `case-gallery-graph.ts`）。
   - 每套案例聚焦呈现：**一句人话说明 + 顶部醒目的立即体验/下载按钮 + 大图实拍轮播 + 3 条用户视角交付亮点 + 低调次级入口「看完整制作过程 ↗」**（直达博客与完整档案页）。
3. **第 3 屏（`#start` + 轻量化 `#reading`）：极简下载收尾与二级深度入口**
   - 呼应视频收尾金句（「从记住一件事，到长出一支团队。」），给出 `下载桌面端`、`浏览现成专家团`、`3 分钟快速开始`。
   - 底部单行轻量化引导「想了解自进化原理、架构与实测？前往 文档 / 博客 / 系统论文 / GitHub ↗」。
4. **顶部导航与旧路径清理**
   - `OcHeader.astro` 锚点收敛为：`宣传片`（`#video`）、`真实案例`（`#gallery`）、`专家团`、`文档`、`博客`、`更新日志`。
   - 同步删除不再使用的 `OcEmbeddedWorkbench.astro`、`src/content/embedded-webui.ts`、`src/lib/case-gallery-graph.ts`，保持单一事实源。

## 二、验证清单

- [x] `bun run --cwd packages/web check` 通过（零 Astro/TypeScript 类型错误）
- [x] `bun run --cwd packages/web build` 通过（374 个静态页面与 `opencorvus-web.mjs` 运行时封装成功）
- [x] `bun run --cwd packages/web test:web`、`bun run --cwd packages/web runtime:smoke` 与 `bun run check:architecture-index` 通过
- [x] 可见 Chromium（Node.js Playwright `headless: false`）访问真实本地构建站点：
  - [x] 中文主页 `/zh-cn/` 浅色与深色首屏截屏核查（标题、按钮、完整 16:9 视频封面首屏完整落入 `1440×900` 折叠线上方；并已修复初版审片发现的 4 处圆角、首屏高度、英文浮标遮挡与收尾断行细节后二次截屏复核通过）
  - [x] 点击章节胶囊 `0:57` 验证 `youtube-nocookie.com/embed/O0Al8Qz6kKs?autoplay=1&rel=0&modestbranding=1&playsinline=1&start=57` iframe 正确挂载并带 `referrerpolicy="strict-origin-when-cross-origin"`
  - [x] 中文主页 3 个案例切换、图片轮播与行动按钮逐项核查（零技术术语墙、零遮挡错位）
  - [x] 英文主页 `/` 首屏与案例区核查（100% 英文界面语言，无中文混漏）
