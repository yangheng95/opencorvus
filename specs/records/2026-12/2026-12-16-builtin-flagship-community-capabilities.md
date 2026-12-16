# 原生内建四大高热度社区插件核心能力方案（`vision_inspect` + `archify` + `open-design` + `nuwa`）

## Recall

- **用户原始要求**：前期评估兼容 DeepSeek Harness（简称 DSH，DeepSeek 开源智能体运行框架）插件系统后，用户确认“不需要兼容，因为大部分功能都有了，有的插件也可以直接把功能做进来”，随后明确指令：“那就填几个酷插件先做进来”（挑选若干高热度、酷且互补的社区插件能力直接原生内建到 OpenCorvus）。
- **验收指标**：
  1. **零新增运行时、零双源重叠**：不引入 `@deepseek-ai/cordis` 或任何外部新运行时；复用现有单一可逆扩展容器 `ExtensionHost`、内置技能构建流水线 `generate-builtin-skill-payload.ts`、图像处理依赖 `sharp` / `pngjs` / `pixelmatch` / `ssim.js` 与附件存储 `AttachmentStore`。与现有 `read({ imageRegion })`、`design-taste-frontend`、`web-artifacts-builder`、`grill-me`、`research-report` 保持严格职责正交。
  2. **原生视觉诊断扩展工具 `vision_inspect`（`builtin:vision-toolkit`）**：对标 DSH 高热度视觉工具集 `dsh-vision-toolkit`，提供三项与 `read.imageRegion` 正交的纯观察能力——`inspect`（精确像素尺寸、非背景内容包围盒 `px` 与 `0..1000` 归一化坐标、内容像素比、主色板及 Web Content Accessibility Guidelines（简称 WCAG，网页内容无障碍指南）对比度矩阵）、`grid`（叠加 `0..1000` 归一化与像素双标尺坐标网格并发布至 `AttachmentStore`）、`diff`（复用 `evaluateVisual` 计算 Structural Similarity Index Measure（简称 SSIM，结构相似性指数）与逐像素差异率、聚类生成差异区域包围盒 `diff_regions` 并发布视觉差异热力图）。
  3. **四大高热度内置技能（Built-in Skills）**：
     - `archify`（对标 `tt-a1i/archify`，约 11 万星标，Massachusetts Institute of Technology（简称 MIT，麻省理工学院）许可证）：基于真实代码仓证据、Git 差异或架构草案生成可缩放平移、节点搜索、上下游链路追踪、流向粒子动画、代码行级引用抽屉与一键导出 Scalable Vector Graphics（简称 SVG，可缩放矢量图形）/ 高清 Portable Network Graphics（简称 PNG，便携式网络图形）的独立交互式架构与流向探索器；
     - `open-design`（对标 `open-design` / `huashu-design`，约 11.2 万星标，MIT 许可证）：补齐三方向并排无限画布设计工作台（`*.canvas.html`，含状态帧矩阵与实时 Cascading Style Sheets（简称 CSS，层叠样式表）令牌/标尺检查器）、品牌规范冻结协议及多卡片视觉走马灯/信息图交付能力，色彩与版式基础直接引用单一事实源 `design-taste-frontend`；
     - `nuwa`（对标 `nuwa-skill`“女娲造人”，MIT 许可证）：第一性原理心智模型蒸馏（心智透镜、决策启发式与权重、反模式过滤、推理表达基因，支持沉淀为项目复用技能）与多维正交视角决策会诊；
     - `vision-toolkit`：指导智能体组合 `vision_inspect(inspect/grid)`、`read(imageRegion)` 与 `vision_inspect(diff)` 完成界面截图像素级复刻、长图定位与视觉回归闭环。
  4. **安全、权限与工程门禁**：`vision_inspect` 完整接入 `PermissionAuthority`、`externalReadScope`、`readAttachmentRuleScope`、`PermissionPolicyRules` 与 `assertExternalDirectory`（工作区外路径触发 `read_local` 审批，禁止规则对 `filePath` / `comparePath` 及 `attachment:` 定位符全部生效）；保持延迟能力暴露（不增加第 0 轮常驻工具上下文开销，支持 `capability_search` 按需揭示与 `run_script` Programmatic Tool Calling（简称 PTC，程序化工具调用）只读调用）；通过聚焦正向测试及 `typecheck`、`check:dead-code`、`check:package-topology`、`check:module-topology`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`docs:check`、`check:architecture-index`。
- **硬约束**：
  - 不触碰工作区既有未提交无关改动（如 `packages/opencorvus/src/bun/index.ts` 等）；
  - 不重复实现图像裁剪（裁剪与放大继续由 `src/tool/read.ts` 的 `imageRegion` 唯一拥有）；
  - 不委托子代理（用户未要求委托）。
- **已读资料与全仓检索结果**：
  - 已读 `specs/current/architecture/04-extensions.md`、`specs/current/architecture/05-config.md`、`specs/records/2026-12/2026-12-16-dsh-plugin-feasibility.md`；
  - 已读 `packages/opencorvus/src/plugin/index.ts`、`src/runtime/extension-host.ts`、`src/browser-use/extension.ts`、`src/tool/tool.ts`、`src/tool/read.ts`、`src/tool/registry.ts`、`src/tool/global-tools.ts`、`src/tool/tool-id-catalog.ts`、`src/tool/tool-manifest.ts`、`src/agent/tool-pool-data.ts`、`src/agent/tool-pool-contract.ts`、`src/agent/platform-capability-sets.ts`、`src/agent/role-contract.ts`、`src/permission/invocation.ts`、`src/permission/authority.ts`、`src/permission/policy-rules.ts`、`src/tool/external-directory.ts`、`src/util/pixel-stats.ts`、`src/browser-preview/visual/evaluate.ts`、`src/visual-qa/annotated-screenshot.ts`、`src/skill/skill.ts`、`src/skill/builtin-payload.ts`、`script/generate-builtin-skill-payload.ts`、`script/check/module-topology.ts`。
  - 全仓检索 `BROWSER_USE_TOOL_IDS`、`design-taste-frontend`、`pixelmatch`、`pngjs`、`sharp`、`readInputPaths`、`readAttachmentRuleScope`，确认所有注册点、权限门禁点、共享像素/视觉比对原语及模块拓扑校验入口。

---

## 一、问题深度与影响面分析

### 1. 现状缺口与正交边界

1. **视觉诊断缺口与单源复用**：
   - 现有 `read` 工具已通过 `imageRegion`（`x1, y1, x2, y2` 归一化 `0..1000` 坐标与 `zoom` 倍率）拥有局部图像裁剪能力；`src/util/pixel-stats.ts` 拥有 `decodePNGBuffer`、`contentPixelRatio`、`uniqueColorBucketCount`；`src/browser-preview/visual/evaluate.ts` 拥有 `evaluateVisual`（SSIM + `pixelmatch`）。
   - 但通用会话与开发智能体缺少直接调用这些底层原语的公开工具：面对参考设计图、长页面截图或前后渲染截图时，模型无法精确获取主色板与 WCAG 对比度，无法在原图叠加 `0..1000` 坐标网格辅助定位 `imageRegion`，也无法对两张本地图片或附件直接生成量化差异区域包围盒与热力图。
   - 新增 `vision_inspect` 只提供 `inspect`、`grid`、`diff` 三个与 `read.imageRegion` 完全互补的动作，输出的 `0..1000` 坐标直接对齐 `read.imageRegion` 输入契约，不设重复的 `crop` 动作。
2. **高热度方法论与可交互产物技能缺口**：
   - `design-taste-frontend` 与 `web-artifacts-builder` 负责单页面视觉品味与前端工程质量，但缺少：
     - **系统架构与代码流向交互探索器（`archify`）**：将真实代码拓扑、请求调用链、数据血缘或拉取请求（Pull Request，简称 PR）变更渲染为可搜索、可追踪上下游路径、带流向动画与 `file:line` 证据抽屉及 SVG/PNG 导出的独立 HyperText Markup Language（简称 HTML，超文本标记语言）画布；
     - **多方向设计画布与视觉交付物工作台（`open-design`）**：在一张可平移缩放的无限画布上并排对比三套差异化设计方向与多状态画板、内置 CSS 标尺与令牌检查器、支持品牌规范提取锁死及多卡片走马灯/矢量信息图交付；
     - **第一性原理心智蒸馏与多维决策会诊（`nuwa`）**：超越表面语录模仿，提炼领域大师/架构师的心智模型、启发式决策规则与反模式清单，或召集正交心智框架对复杂架构/产品难题进行张力会诊。

### 2. 影响面清单

| 维度 | 触及模块 / 文件 | 变更性质与风险控制 |
| --- | --- | --- |
| 原生扩展模块 | `packages/opencorvus/src/vision-toolkit/{protocol.ts,service.ts,tools.ts,extension.ts}` | 新增独立扩展子系统，通过 `ExtensionHost` 的 `builtin:vision-toolkit`（`requiredFeatures: ["coreTools"]`）挂载动态工具提供者与服务句柄，遵循可逆后进先出（Last-In, First-Out，简称 LIFO）清理。 |
| 扩展宿主与工具目录 | `src/plugin/index.ts`、`src/tool/tool-id-catalog.ts`、`src/tool/tool-manifest.ts` | 在 `Plugin.loadState` 挂载 `VisionToolkitExtension`；`VISION_TOOLKIT_TOOL_IDS = ["vision_inspect"]` 纳入 `GLOBAL_TOOL_IDS`；`BUILTIN_TOOL_MANIFEST` 标记 `observationOnly: true, workspaceReadOnly: true, ptcAccess: "readonly"`。 |
| 角色能力池与平台集 | `src/agent/tool-pool-data.ts`、`src/agent/tool-pool-contract.ts`、`src/agent/platform-capability-sets.ts` | 授权 `coding` / `chat` / `work` 主会话、任务根执行工具集及可投影模板上界，新增 `"vision"` 平台能力集；**不加入** `CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS` 或现有专家团默认 `*-base` 模板集，确保首轮常驻上下文开销零增长且全部 119 个专家团能力预算不变。 |
| 权限与工作区边界 | `src/permission/invocation.ts`、`src/permission/authority.ts`、`src/permission/policy-rules.ts` | `externalReadScope`、`readAttachmentRuleScope` 与 `PermissionPolicyRules` 同时覆盖 `vision_inspect` 的 `filePath` 与 `comparePath`（含 `attachment:` / `/attachment/` 定位符），外部路径严格升级为 `read_local` 审批，任务胶囊通过 `assertExternalDirectory` 校验。 |
| 内置技能源与载荷 | `src/skill/builtin/{archify,open-design,nuwa,vision-toolkit}/**`、`src/skill/builtin-payload.ts` | 新增 4 套内置技能及按需加载的 `references/*.md`、`LICENSE`、`PROVENANCE.md`，运行 `generate-builtin-skill-payload.ts` 生成唯一载荷。 |
| 拓扑、文档与测试 | `script/check/module-topology.ts`、`specs/current/architecture/04-extensions.md`、`test/vision-toolkit/vision-toolkit.test.ts` | `src/vision-toolkit/extension.ts` 加入 `cleanImportEntrypoints`；同步更新架构文档与索引；编写聚焦正向测试覆盖工具执行、图像产物物化、权限边界与内置技能加载。 |
| 数据库 / 公共 API / UI | 不适用（明确排除） | 无数据库结构变更；无 HTTP 路由或软件开发工具包（Software Development Kit，简称 SDK）变更；无前端组件改动（新内置技能自动通过既有 `SkillManager` 在设置面板展示）。 |

---

## 二、详细设计

### 1. `vision_inspect` 原生视觉诊断子系统（`src/vision-toolkit/`）

- **输入契约（`VisionInspectParamsSchema`）**：
  - `action: "inspect" | "grid" | "diff"`；
  - `filePath: string`：工作区相对路径、绝对路径或当前项目 `attachment:` / `/attachment/` 定位符（栅格图像 PNG / Joint Photographic Experts Group（简称 JPEG，联合图像专家组格式）/ WebP / Graphics Interchange Format（简称 GIF，图形交换格式）/ AVIF / TIFF）；
  - `comparePath?: string`（仅 `action === "diff"` 必填）：待对比候选图像路径或附件定位符；
  - `maxColors?: number`（`inspect` 可选，默认 `8`，范围 `3..16`）：主色板提取上限；
  - `gridDivisions?: number`（`grid` 可选，默认 `10`，范围 `4..20`）：坐标网格等分数（默认 `10` 即每格对应 `100/1000` 归一化刻度，同时标注真实像素刻度）；
  - `threshold?: number`（`diff` 可选，默认 `0.1`，范围 `0..1`）：`pixelmatch` 颜色容差。
- **执行细节**：
  - **路径与字节读取**：统一先用 `AttachmentStore.resolveReadLocator` 解析附件，再用 `isSessionOwnedToolOutputTarget`、`assertExternalDirectory` 与 `executionFiles(ctx)` 安全读取字节，经 `sharp(bytes, { failOn: "error", pages: 1 }).autoOrient()` 获取方向校正后的 RGBA（Red-Green-Blue-Alpha，红绿蓝透明度四通道）与 PNG 缓冲，并对单图最大像素预算施加硬护栏（边长 ≤ 16384，总像素 ≤ 67,108,864），防止异常超大图片耗尽内存。
  - **`inspect`**：
    - 复用 `decodePNGBuffer`、`contentPixelRatio`、`uniqueColorBucketCount`；
    - 单遍扫描非透明像素计算背景众数色、非背景内容包围盒 `contentBounds`（同时给出 `pixels: { x, y, width, height }` 与对齐 `read.imageRegion` 的 `normalized1000: { x1, y1, x2, y2 }`）；
    - 按 4-bit 色彩桶聚合真实像素均值 RGB，输出前 `maxColors` 个主色（`hex`、`rgb`、`share`、`relativeLuminance`、`contrastVsWhite`、`contrastVsBlack`、`contrastVsBackground` 及 WCAG AA `4.5:1` / 大字号 `3.0:1` 可读性标记）。
  - **`grid`**：
    - 生成高对比双描边（深色底衬 + 亮青/洋红刻度线与角标，保证浅色和深色界面截图均清晰可读）SVG 覆盖层，顶部与左侧绘制 `0..1000` 归一化刻度，底部与右侧绘制真实像素坐标，经 `sharp.composite` 合成为 PNG 并写入 `AttachmentStore.write`，通过 `attachments` 返回图像部件及坐标换算摘要。
  - **`diff`**：
    - 将基准图与候选图统一转为方向校正 PNG 缓冲，调用共享 `evaluateVisual` 取得 `overallScore`、`ssimScore`、`pixelDiffPercent`、`mismatchedPixels`、`dimensionsMatch` 与差异热力图；
    - 在比较网格（如 `32×32` 网格单元连通分量合并）上对真实差异像素做 8-邻域连通聚类，输出按差异像素数降序排列的前 12 个 `diffRegions`（每个含 `pixels: { x, y, width, height }`、`normalized1000: { x1, y1, x2, y2 }` 与 `changedPixels`），并将差异热力图写入 `AttachmentStore.write` 作为正式图像附件返回，供模型直接搭配 `read({ filePath: comparePath, imageRegion: region.normalized1000 })` 放大复核。

### 2. 四大内置技能（`src/skill/builtin/`）

1. **`archify`**：
   - `SKILL.md`：定义证据采集（禁止臆造模块名，代码仓必须绑定真实文件与符号）、图谱范式选择、结构化图数据建模、自包含交互式 HTML 渲染与布局自检闭环；
   - `references/diagram-paradigms.md`：6 种核心图谱（分层系统拓扑、请求生命周期时序、数据管道与血缘、确定性状态机、模块依赖有向无环图、PR 变更影响导读）的数据结构与视觉编码规范；
   - `references/interactive-viewer-blueprint.md`：零构建单文件 HTML + 内联 SVG 交互查看器标准架构（平移缩放视口、关键字过滤、点击节点高亮全链路前驱/后继边与流向动画粒子、右侧 `file:line` 证据详情抽屉、明暗双主题切换、正交/三次贝塞尔防交叉连线与客户端原生 SVG / 2x PNG 导出实现）。
2. **`open-design`**：
   - `SKILL.md`：定义品牌规范提取冻结（`brand-spec.md`，有参考图时联动 `vision_inspect` 提取精确色板与对比度）、三方向差异化设计探索规则（构建前明确三种构图/气质路径）、无限画布多画板并排预览与视觉资产交付标准，调色板与版式统一引用 `design-taste-frontend`；
   - `references/artboard-canvas-architecture.md`：交互式多方向设计画布（`*.canvas.html`）蓝图——支持无限画布平移缩放、3 套方向画板与多状态帧（默认/悬停/空态/错误/暗色）并排对照、点击任意组件查看 CSS 令牌/间距标尺并一键复制代码；
   - `references/visual-deliverable-formats.md`：多卡片社媒/产品发布走马灯、高密度矢量信息图与架构对比海报的精确尺寸、排版栅格及浏览器端 PNG/SVG 导出规范。
3. **`nuwa`**：
   - `SKILL.md`：定义“心智蒸馏”与“多维视角决策会诊”双入口工作流、一手信源核验铁律（拒绝伪造名言与表面口头禅角色扮演）及可复用项目技能落盘规范；
   - `references/cognitive-distillation-protocol.md`：四层心智提取框架（第一性原理心智透镜、带权重的决策启发式、逆向思考与反模式禁令、推理链与表达基因）及真伪校验清单；
   - `references/decision-council-matrix.md`：面向架构演进、产品定位、商业博弈与复杂取舍的正交视角选型表、交叉质询模板与可证伪行动触发器输出格式。
4. **`vision-toolkit`**：
   - `SKILL.md`：定义何时使用 `vision_inspect`（`inspect` / `grid` / `diff`）与 `read({ imageRegion })` 协同完成界面截图复刻测量、超长截图网格分块精读、无障碍对比度诊断及像素级回归修复循环。

---

## 三、实施与验证步骤

1. 实现 `packages/opencorvus/src/vision-toolkit/{protocol.ts,service.ts,tools.ts,extension.ts}`，接入 `Plugin.loadState`、工具目录、权限边界与模块拓扑清单。
2. 编写 `packages/opencorvus/src/skill/builtin/{archify,open-design,nuwa,vision-toolkit}/` 全部源文件，运行 `bun packages/opencorvus/script/generate-builtin-skill-payload.ts` 更新 `src/skill/builtin-payload.ts`。
3. 编写 `packages/opencorvus/test/vision-toolkit/vision-toolkit.test.ts` 正向测试，覆盖：
   - `ExtensionHost` 挂载/卸载可逆性与 `ToolRegistry` / `capability_search` 发现；
   - `vision_inspect` 的 `inspect`（尺寸、内容包围盒、色板与 WCAG 对比度）、`grid`（网格叠加附件落盘）与 `diff`（SSIM、像素差异聚类包围盒与差异热力图附件）；
   - 工作区内免弹窗、工作区外路径触发 `read_local` 权限描述符，以及 `permission_rules.deny` 对 `filePath`、`comparePath` 和 `attachment:` 的拦截；
   - 四大新增内置技能的完整解析、`auto_detect` 触发匹配及 `references/*.md` 支持文件读取。
4. 执行 `bun run typecheck`、`bun run check:dead-code`、`bun run check:package-topology`、`bun run check:module-topology`、`bun run check:expert-squad-topology`、`bun run check:expert-squad-capabilities`、`bun run docs:check`、`bun run check:architecture-index`。
5. 核对 `git status --short`，确保无关工作区改动完好保留，创建清晰提交并按规范拉取合并上游后推送。
