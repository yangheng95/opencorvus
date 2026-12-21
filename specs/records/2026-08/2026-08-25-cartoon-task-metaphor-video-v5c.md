# OpenCorvus 卡通任务隐喻技术故事 V5C

状态：**MATERIAL TRIAL ONLY / 不替换 V5R，四支通过试镜只作为 V5R 局部 B-roll**

用户随后纠正：不得把该物料发展成独立 V5C 大纲。本文保留素材探索、淘汰证据和可复用视觉语法；最终片的唯一故事与结构 authority 仍是 V5R。通过片段只允许按 V5R 合片边界用于 R01、R02 与 R07。

## Recall

### 用户原始要求与最新纠正

- 从个人用户真实痛点开始：Agent 在有限上下文里忘记约束、不按计划执行、擅自停止和交付未完成品；多 Agent 并排也不会自然形成可靠协作。
- 以故事为核心，案例只占很小比例；技术机制必须看得懂，不能做 PPT、卡片墙、企业宣传片或只有文案对应却无法理解的抽象隐喻。
- 全部角色为统一风格的动画角色，不出现真人；Agent 使用同一视觉体系，不使用乌鸦或 Corvus 角色意象。
- 命令有真实打字效果；穿插真实技术证据；结尾列出个人工作中的长工作流场景。
- 有机讲清 Mission、多个异构专家团、持久任务、Artifact 证据交接、验收回修、恢复和专家团自进化。
- 加入 WorkBuddy、DeepSeek Harness、Codex、Claude 的位置关系，但不做未经证据支持的绝对排名；OpenCorvus 的开源、自托管、审计、可组合及官网已有核心能力不得遗漏。
- 片头和片尾包含 OpenCorvus 官方品牌、Logo、官网、作者和主仓；案例段包含实例仓；五分钟以内。
- 最新纠正：用户提供的卡通专家团信息图可作为最初所需“卡通任务隐喻”的参考，但只能在 V5R 的既有故事、桌面证据与段落边界内择优使用；不能替换 V5R 或发展为独立大纲。
- 任一片段质量不足必须淘汰并重新生成；只有逐镜抽帧通过后才能拼接。

### 验收指标

1. 前 20 秒由同一位个人用户和一项越来越失控的长任务建立痛点；品牌仅作角标签名。
2. 至少 70% 时长由卡通角色与可观察动作推进；真实桌面只承担技术证据和案例证明。
3. 用户、单执行 Agent、Mission 协调者、研究/开发/测试专家团使用稳定的角色、服装和色彩；同一角色跨镜不漂移。
4. 核心物件固定：任务卷轴、有限上下文带、持久 Mission 地图、版本化 Task 票、带 digest 的 Artifact 包裹、绿色验收印、紫色 blocker、版本徽章和 rollback 收据。
5. 每场只讲一个因果；静音观看仍能分辨“失败原因→机制动作→可检查结果”。
6. H3 只生成人物、空间、物件和动作；所有可读中文、代码、状态、指标、Logo、网址和真实 UI 由确定性后期生成。
7. 产品机制遵守当前架构：durable facts 后由模型判断并发出真实 coordination call；旧 physical attempt 在 lease 过期后终结，successor activation 重读事实；Artifact 使用 `type/source/locator/digest`；独立 reviewer 决定 accepted/rejected/blocked；反馈候选与冻结 metric campaign 是两条不同进化路径。
8. 案例数字与 `single seed / 1,800 examples / fixed-run evidence only` 同屏，不宣传普遍性能或伪造终态。
9. 16:9、1920×1080、中文旁白与字幕、约 3:50–4:30；在移动端缩放预览仍能理解主体动作。
10. 每个 H3 take 抽取首、25%、50%、75%、尾五帧并检查角色一致、动作连续、无多肢/融化/穿模/乱码；不合格 take 保留证据并重抽。最终拼接只接收 SHA 绑定的通过 take。

### 参考输入

- 卡通任务隐喻截图：[`specs/artifacts/2026-08-25-cartoon-task-metaphor-reference.png`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-task-metaphor-reference.png)，SHA-256 `3dc22a11032844be06012745aa2c3439bf8926acab0f4a2929f5791de7295690`。
- 用户提供网页物料：`specs/artifacts/2026-08-25-opencorvus-story-reference.html`，SHA-256 `06518939a12770576bda31ae2281f616595bad8f4557e1db102048bf67c442f6`。
- 官网当前鸟形 Logo 与字标只用于品牌签名，不作为角色或世界观物件。
- 现有 MiniMax H3 单 RTX 5090 本地运行器、Ref2VA/I2VA 输入契约、真实 DeBERTa Mission 证据、V5R 三轮淘汰门禁记录。

### 全仓搜索与浏览结果

- [`generate-local-h3.py`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/script/video/minimax-h3-mission-promo/generate-local-h3.py) 已支持带哈希 reference 的 Ref2VA、I2VA 和 FL2VA，能把用户截图作为风格参考并为每次 take 生成 receipt。
- 现有 product-video brief 已规定 H3 不生成 UI、Logo、指标和小字；该边界继续沿用。
- HTML 的“能力工厂→标准角色→编排图”和蓝/紫/绿色动效可迁移；其中 MOSA 命名、网页长读比较分数和缺失的 `opencorvus-collaboration-levels.png` 不进入视频事实口径。
- 浏览器安全策略不允许打开本地 `file://` 页面；已通过源码与用户截图完成只读视觉分析，不采用绕行方式。

### 独立 Agent 反馈

- V5C 四支试镜及门禁账本作为素材证据保留；最终 V5R 仅采用 C01、C02、C03，C02B 因机器人身份漂移被移除。
- 最终 V5R 二次只读复核无未解决发现；V5C 不再单独扩片。

## 影响面与根因

- 可观察问题：V5R 虽然技术正确、可读性改善，但主要画面仍是桌面面板、流程卡和日志；普通用户需要读大量术语才能理解，角色、任务代价和团队协作没有被身体化。
- 直接触发点：V5R 把“桌面”当世界，把每个机制画成独立页面；用户只在输入和 CTA 出现，Agent 与专家团没有持续角色载体。
- 根因：视觉方案缺少一套跨镜不变的角色与物件语法。真实 UI 可以证明事实，却不能替代故事；抽象几何可以解释机制，却不能让 2C 观众代入“我又在替 Agent 管项目”。
- 旧路径未根治原因：增加镜头移动、字号、字幕和技术修正只能提升桌面图的质量，不能把桌面图变成角色故事。
- 修改影响：新建 V5C story/manifest/H3 take 门禁与混合合成器；V5R 保留为拒绝证据，不复用其纯桌面候选。真实案例证据、官方品牌资产和已核验旁白事实可继续使用。
- 风险：H3 可能改变人物脸型、增加肢体、生成伪文字或把 Artifact 变形；通过 reference 锁定、短镜、无文字 prompt、五帧人工门禁和确定性后期控制。

## 冻结视觉语法

- **用户**：一位固定的年轻个人创作者，深蓝头发、白色上衣、橙色小配件；所有痛点、确认和最终收益都回到这位用户。
- **单执行 Agent**：圆角小机器人助手，只负责一个工作单元；上下文带绕在身体外，写满后旧段从尾端脱落。
- **Mission 协调者**：带小旗的罗盘台，不做领域工作；只读取持久地图、选择专家团 Task、等待证据和发出协调动作。
- **专家团**：研究团绿色、开发团蓝色、测试/复核团黄色；每团 3–4 位同风格小角色，职业附件不同但造型同源。
- **Artifact**：可搬运的浅色包裹/文件匣，外部确定性叠加 `type/source/locator/digest`；没有 digest 的空礼盒代表不完整交付。
- **验收**：绿色圆形印章；失败时印章翻为红色退回箭头；无法继续则出现紫色 blocker 与证据袋。
- **持久与恢复**：Mission 地图和 Artifact 留在桌面；旧 Agent 熄灭并离场，继任 Agent 从地图与包裹重新读取，不表现为同一进程复活。
- **自进化**：专家团领口版本徽章从 `v4.1` 生成候选 `v4.2`；用户反馈路线需要橙色确认，metric 路线在冻结赛道复跑，回归候选掉入淘汰箱；安装与 rollback 都留下收据。

## 故事顺序

| 段 | 时长 | 角色动作与技术事实 |
|---|---:|---|
| 01 长任务压到用户桌上 | 0–20s | 用户逐字输入真实项目；模型、CUDA、网页、论文、测试与发布确认变成六件不同形状的任务物件。 |
| 02 单 Agent 的有限上下文 | 20–43s | 机器人不断吞入工具结果，上下文带写满并掉落早期硬约束；它越过测试，递出写着 Done 的空礼盒。 |
| 03 多开会话仍不协作 | 43–59s | 三个机器人重复改同一蓝图，一个等不存在的 checkpoint；用户来回搬运便签。 |
| 04 Mission 把契约放到对话之外 | 59–82s | 用户把目标/约束/验收/依赖钉到持久地图；罗盘台按地图建立版本化 Task。 |
| 05 多个异构专家团接力 | 82–112s | 研究团交 Artifact A，经绿印后开发团读取；开发团交 B，测试团独立复现与回修，最后形成可验收交付链。 |
| 06 Scheduler 与恢复 | 112–139s | 上游未过则下游保持 waiting；事实满足后真实 dispatch 回执点亮。旧执行体熄灭，lease 到期，继任执行体从地图和 Artifact 重建上下文。 |
| 07 Artifact 与独立验收 | 139–164s | 放大包裹的 type/source/locator/digest；测试团退回一次缺陷，开发团修复并由同一复现步骤再次验收。 |
| 08 专家团自进化 | 164–190s | 用户反馈候选与冻结 metric campaign 分屏演出；只有用户确认或同条件指标通过的版本安装，且带 receipt/rollback。 |
| 09 开源与工具位置 | 190–207s | 镜头拉远显示 Mission 层、runtime harness、Codex/Claude coding sessions、WorkBuddy office deliverables；强调互补层级及 MIT/self-host/audit/fork。 |
| 10 DeBERTa 真实证明 | 207–231s | 卡通地图收束到真实 UI/CUDA/论文三组短证据；显示运行时间、Task/专家团/Agent 数与 fixed-run 指标边界、实例仓。 |
| 11 回到个人用户 | 231–250s | 用户收到完整可打开的交付箱；桌面变为毕业论文、课程项目、个人 OSS、副业应用、作品集、独立研究六条可选长工作流。 |
| 12 品牌与 CTA | 250–262s | 与开场不同的完成态：用户坐在整洁桌前，背景仍有专家团继续工作；官方 Logo、作者、官网、主仓和实例仓确定性叠加。 |

## 生产门

1. 先从参考图生成三支 5–6 秒 H3 试镜：用户+任务、单 Agent 丢失约束、三专家团 Artifact 接力。
2. 三支试镜必须先通过角色一致性、物件可识别和无文字污染门；失败 take 保留并重抽。
3. 试镜通过后才扩展完整 12 段 H3/确定性混合镜头；不把单张信息图平移缩放冒充动画。
4. 每镜独立签收；总片拼接器只接受当前 manifest 与 physical take SHA 一致的片段。
5. 完整片再抽取逐场五帧、字幕安全区、音频峰值、时长和真实证据边界；独立 Agent 复核无发现后交用户观看，用户认可前不 push。

## H3 试镜结果

四个通过镜头均来自本地单张 RTX 5090 的真实 MiniMax H3 生成，原生工作分辨率 `608×352 @ 24fps`，每个 take 带生成 receipt、模型/工作流/输入引用 SHA 和五帧检查。合片前按物理文件 SHA 再次验证；淘汰 take 未删除。

| Shot | 通过 take | 淘汰数 | 人工门结论 |
|---|---|---:|---|
| C01 用户与长项目 | `take-003-2857426cfe27` | 2 | 同一用户、六类任务物件、停止输入并扶额；无第三方 Logo 或多肢。 |
| C02 有限上下文 | `take-005-38933233d45c` | 4 | 单机器人、固定分段环带、蓝段写满、唯一橙色旧约束脱落；无人物、面板或乱码。 |
| C02B 残缺交付 | `take-001-8391795552b6` | 0 | 同一用户与机器人；实体礼盒开盖后仅一张薄纸、多格为空；用户失望。 |
| C03 专家团交接 | `take-003-94e4fe0b8b5c` | 2 | 三位研究专家携唯一 Artifact 穿过绿色验收门，三位开发专家接收并读取；无卡片标题或伪文字。 |

关键淘汰证明了门禁有效：C01 笑着面对堆积任务、Apple-like 假 Logo；C02 额外人物/专家面板/乱码、全局 runtime prompt 污染；C03 Mission 被画成机器人、三团退化为带标题卡片墙，均未进入试镜合片。

为 C02 使用了 Skill 允许的首尾帧约束：以内置图像编辑模型精确移除 H3 take-002 首尾帧中的背景人物/面板/伪文字，只保留机器人与环带状态；清理图分别存为 [`specs/artifacts/2026-08-25-cartoon-context-start-clean-v1.png`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-context-start-clean-v1.png) 与 [`...context-end-clean-v1.png`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-context-end-clean-v1.png)，随后由 H3 FL2VA 生成通过视频。图像编辑没有直接替代视频动作。

通过片段视觉证明：

- 成片：`D:/myhexin-local/demos/opencorvus-cartoon-v5c-20260825/opencorvus-cartoon-v5c-visual-trials-5d9e341d32d2.mp4`
- SHA-256：`f5e42feac3d9ae85207c6edd4ee37869994cfe2a6bc071ccbd42cecf7eec51cf`
- 结构：`1920×1080`、H.264、AAC 双声道、约 26.3 秒；仅由四个 SHA 绑定的 accepted take 构成。
- 门禁账本：[`script/video/minimax-h3-mission-promo/v5c-cartoon-take-gates.json`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/script/video/minimax-h3-mission-promo/v5c-cartoon-take-gates.json)。
- 合片器：[`script/video/minimax-h3-mission-promo/compose-v5c-cartoon-trials.py`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/script/video/minimax-h3-mission-promo/compose-v5c-cartoon-trials.py)；输入绑定当前 manifest、门禁账本、合片器和四个源片 SHA。
- Inspection：`D:/myhexin-local/demos/opencorvus-cartoon-v5c-20260825/trial-inspection/opencorvus-cartoon-v5c-visual-trials-5d9e341d32d2/inspection.json`，结构检查通过并生成四镜代表帧总览。
