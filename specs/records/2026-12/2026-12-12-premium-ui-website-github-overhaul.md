# 工作台高级感重构、官网高转化改版与 GitHub 品牌门面升级方案

## Recall

- **用户原始要求**：
  1. `这UI怎么改来改去都改不出高级感，像是old school？当前的网站和github页面没有成熟的营销方案，review并给出问题与方案`
  2. `你自己来帮我推进解决所有问题，不着急发布`
- **硬约束**：
  - 严格遵守 `AGENTS.md` 全部规范：先分析并落盘 `specs/` 方案再修改源码；单一事实源，禁止双源、兼容壳或后备路径。
  - **历史决策兼容**：遵守 [2026-12-08-titlebar-menubar-restore.md](2026-12-08-titlebar-menubar-restore.md) 中已确立的用户明确偏好——顶部菜单栏（`File / Edit / View / Help`）保持常驻展开（绝不缩回 `...` 折叠按钮），首页起步建议保持轻量单行胶囊（绝不退回笨重双行截断大卡片），通过去线框化、排版字重比例和固有宽度解决美感问题。
  - **令牌与国际化契约**：Overlay 样式改动必须 100% 通过 `packages/overlay/script/check-css-token-usage.ts`（浅色与深色对称令牌、字号/行高/字体族唯一权威、间距与动画时长阶梯）及 `check:i18n`；官网改动必须保持 [public-website.md](../../current/architecture/public-website.md) 全部路由、下载清单与双语契约并通过 `packages/web` 既有非 UI 数据/注册表检查。
  - **UI 验收红线**：严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；所有界面与网页改动必须通过真实服务 + 可见 GUI（Graphical User Interface，图形用户界面）浏览器（`headless: false`，Node.js Playwright）交互、截图并由人工逐张审阅原图完成验收。
  - **工作区安全**：完整保留工作区 171 项无关跟踪删除文件，绝不执行 `git reset`、`git clean` 或粗暴回退；暂不派发 `0.2.0beta` 发布标签，待全部视觉、官网与 GitHub 问题解决并验收通过后再统一进入发布。
- **已读核心代码与资料**：
  - Overlay：`packages/overlay/script/check-css-token-usage.ts`、`packages/overlay/src/styles/tokens/design-language.css`、`cascade/{light,dark}.css`、`primitives/button.css`、`surfaces/{titlebar,sidebar,conversation,composer,workspace,settings}.css`、`components/{BrandLogo,ProjectDeliveries}.tsx`、`components/titlebar/TitlebarMenubar.tsx`、`components/settings/ReleaseNotesPanel.tsx`、`opencorvus-logo-{light,dark}.svg`、`specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-08-titlebar-menubar-restore.md`。
  - Website：`packages/web/src/components/{OcLanding,OcHeader,OcHeroBackdrop,OcCaseGallery}.astro`、`content/{landing-copy,case-gallery}.ts`、`styles/{tokens,primitives}.css`、`specs/current/architecture/public-website.md`。
  - GitHub：`README.md`、`README.zh-CN.md`、`assets/readme-head.png`、`gh repo view yangheng95/opencorvus`。

## 根因与影响面深度分析

### 1. 工作台（Overlay UI）“Old School”感的物理根因
- **线框套盒（Wireframe Box-itis）**：侧栏顶部 `[新对话]`（`1px` 描边白底）与紧邻的激活导航项 `[对话]`（`inset 0 0 0 1px var(--border)` 白底）上下叠成两个紧贴的描边盒子；首页起步建议 `.chat-home-suggestions` 使用 `grid-template-columns: repeat(3, minmax(0, 1fr)) auto` 配合 `1px` 边框，把“做网页”三个字硬拉成右侧留有大片死白的空心线框管；`持续目标` 与次级工具栏也普遍带静止边框。
- **零层次“死平（Dead Flat）”**：`light.css` 与 `dark.css` 将 `--shadow-composer` 与 `--shadow-canvas` 全部置为 `0 0 0 0 transparent`，导致核心输入区（Composer）贴在白底上毫无悬浮触感，退化为普通网页 `<textarea>`。
- **色彩与顶栏主次冲突**：工作台已经是纯粹单色体系，但 `opencorvus-logo-{light,dark}.svg` 仍硬编码高饱和三色宝蓝（`#163a8c/#1f82ff`），与单色侧栏撞色；常驻顶栏菜单项（`文件 编辑 视图 帮助`）采用与正文相同的 `13px/520` 强对比字重，与下方品牌行争抢视觉重心。
- **中文字体与标题字重偏闷**：`--font` 仅声明 `"Geist Variable", "Noto Sans SC Variable"`，未优先调用系统高精度中文屏显字体（`PingFang SC`、`HarmonyOS Sans SC`、`MiSans`），且 `28px` 首页标题使用 `600` 粗体，在 Windows 下笔画粗黑板滞。
- **交付面板重复噪音**：`ProjectDeliveries.tsx` 对每条文件产物无条件渲染 `summary.task.title` 作为副标题，导致同一任务的 150 个交付文件连续重复印出 150 遍相同任务名。

### 2. 官网（`opencorvus.com`）营销与转化瓶颈
- **首屏缺失产品视觉**：右半屏 50% 核心区域仅放置一个敲 3 行 `git clone` 的小灰框，与左侧“下载桌面端”主行动号召自相矛盾，访客前 5 秒完全看不到 OpenCorvus 的多专家团编排与交付界面。
- **标题重复与差异化淹没**：首屏 `One run. Problem solved.` 与第二屏 `One run. Everything resolved.` 连续重复口号，未能突出真正可核验的工程壁垒（6.5 小时连续执行、94.8% KV Cache 稳态命中率、独立对抗审计自动拦截修复、中断恢复）。
- **案例区视觉过载与色板割裂**：`OcCaseGallery.astro` 同时堆叠 3 张选择卡 + 7 个长胶囊标签 + 5 个混色按钮（含突兀的棕橘色主按钮 `#c2410c` 与宝蓝边框）+ 500 字编号委托书全文，扫读成本极高；`OcHeroBackdrop.astro` 暖粉橙渐变与产品极简精密调性脱节。
- **缺少品类对比锚点**：未直接回答开发者“已有交互式编程副驾驶（Copilot/CLI）或编排类库，为何还需要 OpenCorvus 长程 Harness”的核心决策问题。

### 3. GitHub 仓库与双语 README 瓶颈
- **真实失效徽章与过期信息**：`README.md` / `README.zh-CN.md` 顶部引用已不存在的 `typecheck.yml` 工作流徽章，且硬编码 `Bun 1.3`（实际为 `Bun 1.4`）；两排 10 个 `for-the-badge` 大色块显旧。
- **深色模式白底膏药与旧版调试主图**：`assets/readme-head.png` 含不透明白底，在 GitHub 深色模式下形成刺眼白块；主截图仍为 `v0.1.63` 且正文含 `nuance.92`、`CI [.9312916666666667,...]` 等未格式化调试文本；案例表格单格塞入 220 词极难阅读。
- **仓库元数据偏弱**：GitHub 仓库简介含 `"DIY your own..."` 弱化了专业工程定位，Topics 缺少主流检索词。

## 三大工作流实施方案

### 工作流 A：Overlay 工作台高级感重构
1. **单色精雕品牌徽标（`packages/overlay/src/opencorvus-logo-{light,dark}.svg`）**：将三层羽翼切面升级为高对比黑曜石（浅色 `#111113 / #323238 / #5c5c66`）与钛白粉笔（深色 `#f4f4f5 / #c4c4cc / #8e8e98`），使工作台与官网顶栏徽标同源统一。
2. **微材质光影与呼吸边框（`light.css`、`dark.css`、`composer.css`）**：保持普通卡片零阴影，但为 `--shadow-composer` 赋予双层微环境影（浅色低透明接触影 + 漫射影；深色 `1px` 顶部内高光 + 深邃环境影），为 `--shadow-canvas` 增加极轻边缘分离感，将静止 `--border` 微调至柔和光学对比。
3. **去线框套盒治理（`sidebar.css`、`conversation.css`、`titlebar.css`、`settings.css`）**：
   - 顶栏常驻菜单 `File / Edit / View / Help` 降噪为精致次级字号与柔和灰度（`--ui-font-secondary` + `--text-muted`，悬停/展开提亮），保持全部键盘快捷键与无障碍属性不变；
   - 侧栏“新对话”与激活导航项去除 `1px` 闭合描边，改为柔和无框色阶（`--subtle-2` / `--selected-wash`）与 `10px–12px` 现代圆角；
   - 首页 `.chat-home-suggestions` 改为居中自适应宽度 `flex-wrap` 布局，胶囊改为固有宽度无框微底色（`--subtle-2`），彻底消除拉伸空心管；首页大标题字重调为 `520`（`--ui-font-weight-medium`）；
   - 设置面板内容区建立舒适阅读宽度节奏并弱化多余外框。
4. **中西文屏显字体栈升级（`design-language.css` + `check-css-token-usage.ts`）**：同步将 `--font` 与 `--mono` 纳入 `"PingFang SC", "HarmonyOS Sans SC", "MiSans"` 优先回退链，确保 `check:css-tokens` 唯一契约通过。
5. **交付物列表降噪（`ProjectDeliveries.tsx`）**：文件型交付物主行显示纯净文件名，副行优先显示所在相对目录（仅在跨子任务名称不同时附加任务标题），消除同名副标题刷屏。

### 工作流 B：官网（`opencorvus.com`）定位与视觉转化升级
1. **统一单色 + 克制电光蓝视觉系统（`tokens.css`、`primitives.css`、`OcHeroBackdrop.astro`）**：收敛暖橙/粉紫杂色，背景升级为冷冽画廊白 / 深邃黑曜石微网格与极淡银蓝光晕，全站主按钮统一为高对比单色胶囊。
2. **首屏 Hero 重构 + 交互式产品舞台（`OcLanding.astro`、`landing-copy.ts`）**：
   - 双语标题直击“数小时复杂工程 / 多专家团端到端核验交付”品类定位，消除与第二屏的重复口号；
   - 右侧升级为多标签 **Mission Control 产品舞台**：默认展示多专家团执行链路（输入规格 → 调研/实现/独立对抗审计拦截自修 → 多格式已核验交付物 + 实时缓存与时长遥测），同时完整保留“源码构建 / 启动服务”终端标签；
   - 首屏下方新增 4 项可核验硬指标横带（`6h 31m`、`94.8% KV Cache`、`122` 签名专家团、`87` 模型服务商）。
3. **旗舰案例画廊提纯（`OcCaseGallery.astro`）**：更新区块标题避免重复；去除棕橘色突兀按钮，统一黑白高对比动作栏；将 500 字长委托书收纳进可展开的“查看完整任务规格 / View full mission specification”折叠块，默认突出核心输入摘要、3 项关键成果与协作拓扑图。
4. **新增“品类定位对比（Why OpenCorvus）”区块（`OcLanding.astro`、`landing-copy.ts`）**：清晰对比“交互式编程助手 vs 编排开发框架 vs OpenCorvus 长程多专家团 Harness”的适用边界。

### 工作流 C：GitHub 品牌门面与双语 README 升级
1. **深浅色自适应透明矢量头图（`assets/readme-head-light.svg`、`assets/readme-head-dark.svg`）**：通过 `<picture>` 按 `prefers-color-scheme` 自动切换，彻底消除 GitHub 深色模式白底块。
2. **全新 `v0.2.0beta` 实机工作台高清截图**：基于工作流 A 改版后的真实界面重新采集干净、无调试乱码的桌面工作台展示图。
3. **重写双语 `README.md` 与 `README.zh-CN.md`**：修复失效的 `typecheck.yml` 徽章与过期的 `Bun 1.3` 标记，精简为单行 5 枚扁平徽章；将 220 词拥挤大表重构为高可读性的三大旗舰实录模块 + 品类定位对比表 + 清晰快速开始。
4. **更新 GitHub 仓库元数据**：使用 `gh repo edit` 更新专业英文简介与高流量检索 Topics。

## 验收计划与执行实证

1. **Overlay 静态与构建门禁（全部通过）**：
   - `bun run --cwd packages/overlay check:css-tokens`：`12,014` 处令牌引用、`276` 项全局无环令牌、`57` 份样式表与 `462` 个 TS/TSX 文件全部符合契约，exit 0。
   - `bun run --cwd packages/overlay check:i18n`：`2` 语言、`3,774` 顶层键全部对齐，exit 0。
   - `bun run --cwd packages/overlay typecheck` 与 `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：exit 0。
2. **Overlay 真实可见 GUI 视觉验收（全部人工审阅通过，零控制台错误）**：
   - 启动隔离 `OPENCORVUS_HOME` 服务与可见 Chromium（`headless: false`，`1440×900`），实拍并逐张审阅浅色/深色 × 中文/英文下的首页（`overlay-after-home-{zh,en}-{light,dark}.png`）、顶栏菜单展开（`overlay-after-menu-zh-light.png`）、设置面板（`overlay-after-settings-{zh-light,en-dark}.png`）、专家团市场（`overlay-after-squads-zh-light.png`）与更新日志页（`overlay-after-releases-{zh-light,en-dark}.png`）。
   - 首轮审图后二次打磨消除设置侧栏搜索框静止描边与外观主题卡片选中态双层外环，复拍确认单色三切面徽标、无框色阶导航、固有宽度起步胶囊与悬浮输入区层次干净锐利。
3. **Website 构建与非 UI 契约检查（全部通过）**：
   - `bun run --cwd packages/web build`：生成全站 `362` 个静态页面、品牌图标产物与服务端运行时（并同步 `platform-facts.generated.ts` `builtInTools: 72`），exit 0。
   - `packages/web` 5 份非 UI 数据与安全测试（`dependency-security`、`document-language`、`platform-facts`、`squad-compositions`、`first-result-download`）：`9/9 pass, 0 fail`。
4. **Website 真实可见浏览器视觉验收（全部人工审阅通过）**：
   - 本地静态预览服务 + 可见 Chromium（`1440×900`）实拍英文/中文 × 浅色/深色首屏 Hero 交付舞台与指标带（`web-after-{en,zh}-hero-{light,dark}.png`）、命令行标签切换（`web-after-en-hero-terminal-light.png`）、旗舰案例画廊与可展开委托规格（`web-after-en-{gallery,brief}-light.png`）及三方品类定位对比（`web-after-{en,zh}-positioning-{light,dark}.png`）。
   - 首轮审图发现中文大标题在 `0.1em` 字距下出现孤字换行及拉丁字母被拉宽（`H a r n e s s`），立即收敛 `:lang(zh) .oc-cjk-spacing` 至 `0.015em` 并优化中文双行标题字号比例，复拍确认两行齐整无孤字。
5. **GitHub 品牌门面、双语 README 与全仓总检（全部通过）**：
   - 交付深浅色透明矢量头图 `assets/readme-head-light.svg` 与 `assets/readme-head-dark.svg`（在 `#ffffff` 与 `#0d1117` 背景实拍 `readme-banners-preview.png` 核验光学居中与右缘对齐），移除过时的白底 `assets/readme-head.png`。
   - 同步采集 `v0.2.0beta` 深浅色双语工作台展示图 `assets/workbench-v0.2-{light,dark}-{en,zh}.png`，重写 `README.md` 与 `README.zh-CN.md`（修复失效的 `typecheck.yml` 徽章为 `test.yml`，更新 `Bun 1.4`，新增四维实测指标表、品类定位对比表与高可读性三大旗舰案例模块），并更新 GitHub 仓库简介与检索 Topics。
