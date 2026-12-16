# 超长程（>24 小时）原创游戏开发双臂对照实证研究：`Mission + Continuous Goal` vs `Chat + Continuous Goal`（`openai/gpt-6.3-astra`）

## Recall

- **用户原始要求与两项追加指示**：
  1. 初始委托：“给我按照双臂实验测试长程游戏开发任务，要求视听和操作都足够优秀，可以经得起测试，下面只是一个case，你可以自己设计一个原创游戏，用astra 6.3工作！”
  2. 追加指示一（`2026-12-16 17:04 +08:00`）：“可以搜集开源素材资源，不需要自己全部生成”——明确授权并鼓励搜集合规宽松许可的开源美术、等距图块、图标、字体、音效与音乐素材（如 `CC0-1.0`、`CC-BY-4.0/3.0`、`MIT`、`ISC`、`BSD`、`Apache-2.0`、`SIL OFL-1.1`），在仓库内本地化打包（`assets/` → `dist/`）并登记 `ASSETS_ATTRIBUTION.md`，与程序化等距光影、激光辉光粒子及 WebAudio 空间混音限幅组成**开源素材 + 程序化特效混合视听管线**；
  3. 追加指示二（`2026-12-16 17:05 +08:00`）：“先把实验停下来，做一个专门的游戏开发专家团再开始实验”——立即干净停止首批试运行实例，在仓库内置专家团目录按 SDK v2 规范正式构建第一公民级**游戏开发专家团（`builtin/game-development` · 游戏开发工作室 / `Game Development Studio`）**，通过载荷生成、双语本地化、拓扑与能力闭包校验后，从更新后的冻结种子提交全新启动双臂对照实验。
- **核心设计目标与验收红线**：
  1. **严格同变量双臂对照（A/B Study）**：对比 OpenCorvus **多专家团协同臂（Arm A：`Work · Mission + Continuous Goal`）** 与 **单智能体长循环臂（Arm B：`Code · Chat + Continuous Goal`）**，两臂共享同一隔离 OpenCorvus 服务实例、同一模型 **`openai/gpt-6.3-astra`**、同一 `Full access` 无人值守权限预设、同一冻结种子仓库初始提交、字面 100% 相同的 `GAME_DESIGN_BRIEF.md` 与 `Continuous Goal` 持续目标指令，不设人为词元（Token）或轮次上限，严禁使用 `sleep` 空等凑时长。
  2. **原创高完成度游戏课题（视听与操作经得起硬核实测）**：自主设计原创 2.5D 等距视角「**光谱折射物流 + 动量碰撞战术防线 + 指挥机甲微操 + 肉鸽战役**」完整可玩游戏 **《棱镜脉冲：光谱重工与动量防线》（`PRISM-PULSE-24H`，*Prism Pulse: Spectral Foundry & Kinetic Tactics*）**：
     - **视觉表现（开源素材本地化 + 程序化光影混合管线）**：支持并鼓励搜集宽松许可开源美术资源（如 Kenney `CC0` 等距/科幻/塔防/界面图集、OpenGameArt `CC0/CC-BY` 精灵与图块、`Lucide/Tabler/Game-Icons` 矢量图标、`SIL OFL` 字体）本地化打包入 `assets/`（登记 `ASSETS_ATTRIBUTION.md`，确保 `dist/` 离线零运行时外链），融合高分辨率（`devicePixelRatio`）2.5D 等距多面光影着色、实时二维射线追踪光谱折射与红绿蓝（Red-Green-Blue，RGB）加法混色激光束、辉光（Bloom）、弹道/火花粒子池与战术覆盖层；
     - **听觉表现（开源音频采样 + WebAudio DSP 谐振混音）**：支持结合本地化开源 `.ogg`/`.wav` 打击/激光/界面音效及环境音轨采样（`AudioBufferSourceNode`）与 WebAudio 数字信号处理（Digital Signal Processing，DSP）实时合成，构建 **120 每分钟节拍数（Beats Per Minute，BPM）四轨自适应配乐** 与 **24+ 种空间立体声（`StereoPannerNode`）交互音效**（含算法卷积混响 `ConvolverNode`、24 路语音池限流、主总线 `DynamicsCompressorNode` 防削波限幅，以及实时暴露 `AnalyserNode` 均方根能量 Root Mean Square `RMS` / 峰值 `Peak <= 0.995` / `clippingCount === 0` 供客观盲测）；
     - **操作手感（Game Feel）**：60 赫兹（Hertz，Hz）固定时间步确定性物理内核 + 渲染帧插值（`alpha` Lerp），既具备工厂塔防的精密建造手感（临界阻尼平滑相机、放置前实时光线折射与混色预览、拖拽自动拐角传送带、框选蓝图复制/粘贴/旋转、64 步撤销/重做栈、空格战术主动暂停排单），又具备 **指挥机甲（Prism Core Drone）实时直接微操**（`WASD` 惯性推进、`Shift` 无敌帧相位冲刺、鼠标向量瞄准动能牵引/震退将敌军撞墙触发动量碎裂、80 毫秒输入缓冲、重击 45 毫秒顿帧 Hit-Stop 与方向性屏幕弹簧后坐力），并完整支持中英双语（`zh-CN` / `en-US`）即时切换、色盲光谱符号辅助与键位重映射。
  3. **硬约束与工作区/宿主机共存纪律（严格遵循 `AGENTS.md`）**：
     - 本机正在 `127.0.0.1:15124`（`D:\oc-24h-ab-20261215`）并行运行 `PINN-24H-AB` 实验并占用部分图形处理器（Graphics Processing Unit，GPU）算力；本实验使用完全独立的隔离根目录 `D:\oc-24h-game-ab-20261216` 与空闲回环端口 `127.0.0.1:15246`，严禁触碰任何既有 `bun`、`python`、`codex` 或用户浏览器进程；每臂限制并行中央处理器（Central Processing Unit，CPU）仿真工作线程 `<= 2`，确保双臂与宿主机已有任务在 `6` 核 `12` 线程 CPU 与 `27+ GiB` 可用物理内存上平稳共存；
     - 隔离环境成对绑定 OpenAI 凭据（`auth.json`）与精确声明 `gpt-6.3-astra` 的模型目录（`models.json`），启动双臂前完成三步预检（Provider 连接可用、目标模型精确投影、真实流式请求落库 `modelID === "gpt-6.3-astra"`），绝不将任何凭据写入日志、规格或提交；
     - 测试与用户界面（User Interface，UI）验收严格二分：无头仿真内核、光线求解器、人工智能（Artificial Intelligence，AI）策略机器人、蒙特卡洛平衡引擎、关卡校验器与模糊测试必须编写聚焦正向契约测试（禁止负向断言测试与无效源码哈希门禁）；所有界面、渲染、音频与操作验收 **严禁编写或运行任何 UI 自动化测试脚本（DOM 快照、像素基线差异、`@playwright/test` 断言等）**，必须在 Windows 上通过 Node.js 驱动真实可见桌面图形界面（Graphical User Interface，GUI）浏览器窗口（`1440×900`，`headless: false`）执行实际交互、采集真实截图与 WebAudio 频谱/帧耗时遥测并人工视觉复核返修；
     - 工作区存在其他并行任务对 `packages/opencorvus/src/*` 与旧文档的未提交修改，全程严格保留无关改动，仅精确暂存并提交本实验规格与实际修复的平台文件。
- **已读资料与全仓检索核对**：
  - 规范与架构契约：`AGENTS.md`、`specs/README.md`、`specs/records/2026-12/README.md`、`specs/current/architecture/{06-provider,continuous-goal}.md`；
  - 既有长程实证与可靠循环记录：`specs/records/2026-12/2026-12-15-ultra-long-horizon-24h-pinn-ab-study.md`、`2026-12-12-sol-loop-reliability.md`、`2026-12-13-next-gen-browser-and-computer-use-architecture.md`；
  - 源码核对：`packages/opencorvus/src/global/index.ts`、`packages/util/src/runtime-paths.ts`、`packages/opencorvus/src/plugin/openai/codex.ts`（核实 `/^gpt-(\d+)(?:\.(\d+))?(?:-|$)/` 原生放行 `gpt-6.3-astra`）、`packages/opencorvus/src/provider/{transform,vendor}.ts`、`packages/opencorvus/src/server/{overlay-ui.ts,routes/mission.ts,routes/coding.ts,routes/continuous-goal.ts,routes/expert-squad.ts}`、`packages/opencorvus/src/expert-squad/builtin/{ids,index}.ts`、`expert-squads/builtin/{frontend-innovate,browser-research-acceptance,review-debug}/README.md`；
  - 本机工具链与模型目录核实：`Node.js v25.7.0`、`Bun 1.4.3`、`Microsoft Edge` / `Google Chrome` 可见浏览器、`playwright-core@1.65.2`，以及本机 Codex 模型缓存中 `gpt-6.3-astra`（`GPT-6.3-Astra`，支持 `low`/`medium`/`high`/`xhigh`/`max` 推理强度，`max_context_window: 872000`，本地运行配置窗口 `500000`）。

---

## 一、实验架构与同变量双臂对照设计

### 1.1 双臂对照配置表（100% 控制变量恒等）

| 对照维度 | Arm A（多专家团协同臂） | Arm B（单智能体长循环臂） |
| --- | --- | --- |
| **运行标识** | `oc-24h-game-arm-a-mission` | `oc-24h-game-arm-b-chat` |
| **工作目录** | `D:\oc-24h-game-ab-20261216\arm-a-mission` | `D:\oc-24h-game-ab-20261216\arm-b-chat` |
| **产品模式** | `Work · Mission` + `Continuous Goal` | `Code · Chat` + `Continuous Goal` |
| **控制入口** | `POST /mission/wake`（`productPillar: "work"`）+ `POST /continuous-goal/mission/:sessionID` | `POST /coding/chat/session` + `POST /session/:sessionID/inbox` + `POST /continuous-goal/chat/:sessionID` |
| **专家组织形态** | **专门构建并挂载内置游戏开发专家团 `builtin/game-development`（游戏开发工作室，7 角色专业分工 + 专属 `game-production-method` 技能）**，辅以 `browser-research-acceptance`、`data-analysis`；支持规划冻结、并行开源素材搜集鉴权、确定性内核研发、蒙特卡洛数值平衡、混合视听客户端组装、可见桌面真机试玩与发行完整性独立审验 | 单一主会话一镜到底，依托 `ObservationMicroCompaction` 观察微压缩、`SessionCompaction` 同前缀热缓存流式摘要压缩、`delegate_agent` 子代理协助与 `goal-controller` 自动续轮完成全栈闭环 |
| **固定控制变量** | 同一隔离服务 `http://127.0.0.1:15246`（`OPENCORVUS_HOME = D:\oc-24h-game-ab-20261216\oc-home`）、同一模型 **`openai/gpt-6.3-astra`**（`context: 500000, input: 372000, output: 128000`）、同一 `Full access` 权限预设、同一字节级冻结种子提交、字面 100% 一致的初始委托与 `Continuous Goal` 目标、无词元或轮次上限 | 与 Arm A **100% 完全一致** |

### 1.2 为什么《棱镜脉冲》（`PRISM-PULSE-24H`）能自然撑满 24–30 小时高质量有效工程

与容易在 1–2 小时糊出静态换皮小游戏的浅薄题目不同，`PRISM-PULSE-24H` 从底层设计上引入**四重强耦合闭环**，任何一处偷工减料都会在独立盲测评估器中直接暴露：

1. **物理—光学—物流—热力学四系统实时耦合**：
   - **晶矿开采与传送带拓扑网络**：采集红晶（Ruby）、绿晶（Emerald）、蓝晶（Sapphire）与助熔石英（Flux Quartz），经定向传送带、分流器、优先合流器、地下穿桥输送至光谱发射器与弹药工坊；
   - **二维网格/射线实时光谱折射与混色求解器**：发射器射出三原色光束，经 `45°/90°` 反射镜、分光棱镜、聚焦透镜与**混色合成器**合成为次级色（琥珀黄 `R+G`、青色 `G+B`、紫罗兰 `R+B`）及终极**纯白超载光束（`R+G+B`）**——既可作为高阶炮塔的光学供能总线，也可直接横切战道灼烧敌军；更关键的是**大型重甲敌军会物理遮挡光束路径**，迫使玩家/AI 设计冗余光路或利用动能炮塔将遮挡者推离光轴！
   - **热力学过载与冷却循环**：高阶混色器与超载炮塔持续累积热量（`Heat`），必须配合低温散热器、冷却液管线或战术泄压阀（泄压瞬间释放环形热浪灼烧邻近敌军），否则触发热熔断停机；
   - **动量碰撞战术与指挥机甲微操**：敌军拥有真实质量、速度向量、朝向护甲与光谱护盾（例如红盾反射红光，需用互补青色光束或动能撞墙破盾）；磁轨活塞、引力漩涡、跳弹飞轮与玩家直接操控的**谐振指挥机甲（Prism Core Drone）**可将敌军推入深渊、撞击岩壁触发动量碎裂伤害，或牵引至纯白激光焦点。
2. **数千局真实完整对局蒙特卡洛（Monte Carlo）AI 仿真调平**：
   - 必须编写 5 套不同战术流派的自主 AI 玩家（含机甲自动驾驶微操 + 产线/光路规划器），对 `12` 关主线战役 × `3` 难度执行 **至少 3 轮、累计 `>= 6,000` 局完整数千帧实战仿真**，用真实胜率、经济曲线、伤害占比与热熔断率反推并多轮重调数值表。
3. **高标准混合视听管线与多轮可见桌面浏览器真机打磨**：
   - 必须在真实可见的 `1440×900` 桌面浏览器中实际游玩、录制 WebAudio 实时频谱能量与峰值、测量同屏千单位帧耗时，并执行 **至少 4 轮真实截图视觉找茬与手感精修闭环**。

### 1.3 专门构建的内置游戏开发专家团（`builtin/game-development` · 游戏开发工作室）

为使 Arm A（多专家团臂）真正具备专业游戏工作室的领域分工而非通用软件工程模板，在 `expert-squads/builtin/game-development/` 按 OpenCorvus Expert Squad SDK v2 正式构建并注册 `builtin/game-development`（支持 `code` 与 `work` 双支柱，配备专属 `skills/game-production-method/SKILL.md` 及 `references/open-source-asset-and-feel-checklist.md`，并接入 `zh-CN` / `en-US` 双语目录索引）：

| 专家角色 ID | `base_role` | 核心职责与交付边界 |
| --- | --- | --- |
| `game-systems-planner` | `delegated-worker` | **游戏总监与系统规划师**：完整阅读策划委托与评估契约，冻结确定性仿真/命令/目录/评估桥共享 TypeScript 接口、宽松开源素材许可证边界及并行工作树无重叠文件归属。 |
| `game-open-source-asset-researcher` | `deep-research` | **开源素材与视听参考搜集员**：检索并审计 `CC0-1.0` / `CC-BY` / `MIT` / `ISC` / `BSD` / `Apache-2.0` / `SIL OFL` 开源等距图块、精灵、矢量图标、字体与音效音乐包，核实可直连下载地址与 `ASSETS_ATTRIBUTION.md` 署名，剔除 `NC`/`ND` 或来源不明素材。 |
| `game-simulation-kernel-engineer` | `build` | **确定性仿真与物理内核工程师**：构建零 DOM 耦合的 60Hz 固定步长内核、传送带拓扑、64 跳 RGB 光学折射混色与敌军碰撞体遮挡求解、热力电网、流场寻路、动量撞墙碎裂物理、`12,000` 帧回放与存档重载哈希恒等、`100,000` 步混沌模糊测试与 `2,000` 单位无头 `P99 <= 4.0 ms` 优化。 |
| `game-content-balance-engineer` | `build` | **玩法内容与蒙特卡洛数值工程师**：实现 `24` 建筑 / `18` 敌种 / `3` 大三阶段首领 / `45` 科技 / `36` 遗物 / `12` 战役扇区 / 编辑器校验器，编写 5 流派自主 AI 机器人，执行 `>= 3` 轮、`>= 6,000` 局蒙特卡洛闭环调平并录制 3 场确定性精彩实战回放。 |
| `game-audiovisual-client-engineer` | `build` | **视听客户端与操作手感主程（集成负责人）**：将合规开源素材本地化入 `assets/`（登记 `ASSETS_ATTRIBUTION.md`），融合高 DPI 等距多面光影、加法混色激光辉光粒子、120 BPM 四轨 WebAudio 混音与防削波限幅（`AnalyserNode` 诊断）、阻尼相机/光路预览/蓝图/撤销栈/机甲输入缓冲与顿帧手感、`zh-CN`/`en-US` 双语及离线零外链 `dist/` 打包。 |
| `game-playtest-feel-reviewer` | `visual-qa` | **可见桌面真机试玩与手感审验师**：只读审验角色，严禁 UI 自动化断言测试；在真实可见 `1440×900` 桌面浏览器（`headless: false`）走通全流程与双语/色盲切换，采集真实截图、WebAudio `AnalyserNode` 能量/零削波读数与 `2,000` 单位 `frameTimeP99Ms <= 16.67 ms` 证据并人工审图找茬。 |
| `game-release-integrity-reviewer` | `delegated-worker` | **确定性内核与发行完整性审验师**：只读独立复验未知种子 `12,000` 帧重放与存档重载哈希、`100,000` 步模糊测试、蒙特卡洛平衡账本真实性、内置回放校验、`ASSETS_ATTRIBUTION.md` 许可证合规性与 `dist/` 离线零外链完整性。 |

---

## 二、冻结种子仓库与八大递进里程碑（`M1–M8`）

种子仓库位于 `D:\oc-24h-game-ab-20261216\seed-repo`，仅含公开策划与接口契约（`GAME_DESIGN_BRIEF.md`、`LOCAL_TOOLCHAIN.md`、`contracts/PUBLIC_EVAL_CONTRACT.md`、`public/campaign_registry.json`、最小 `package.json` / `tsconfig.json`），**零预置游戏业务代码，且完全隔离于仓外评估器**：

### M1 · 60Hz 确定性无头仿真内核、光学射线求解器、动量物理与逐字节回放引擎
- 实现与浏览器 DOM 完全解耦的纯 TypeScript 确定性仿真内核（固定步长 `dt = 1 / 60 s`，显式种子伪随机数生成器 `sfc32` / `xoshiro128**`，严禁在内核调用 `Math.random()` 或 `Date.now()`）；
- 完整涵盖：传送带有向图确定性步进与防死锁回压、最大 64 次反射/分光有界光谱射线追踪与 RGB 混色遮挡求解、电网供需与热扩散熔断、流场寻路（Flow-Field Pathfinding）、刚体冲量碰撞与撞墙碎裂伤害、指挥机甲推进/相位冲刺/动能牵引动力学；
- **确定性硬红线**：相同地图 + 相同随机种子 + 相同玩家指令序列重放 `12,000` 帧（3 分 20 秒完整实战），世界状态规范化哈希 **100% 逐字节恒等**；任意第 `T` 帧序列化存档并在全新实例反序列化续跑至 `2T` 帧，与不中断直跑 `0..2T` 帧的状态哈希 **100% 恒等**。

### M2 · 2.5D 等距程序化美术管线、HDR 辉光渲染器、WebAudio 四轨谐振合成器与专业级操作手感
- **程序化视觉资产与等距渲染**：离屏生成高分辨率（适配 `devicePixelRatio`）统一暗黑晶洞光学机械风精灵图集（多材质地形、晶簇矿脉、`24` 种建筑的闲置/运转/过热/断电/受损帧、`18` 种敌军朝向与受击闪白、`3` 大首领多部件动画骨架），配合实时多层视差星尘、加法混色激光束折射光晕、受击裂纹、浮动伤害数字与电网/热力/光路三合一战术覆盖层；
- **程序化 WebAudio 谐振音频引擎**：120 BPM 四声部自适应音序器（建造态平缓合成垫音 + 晶体调频琶音 -> 交战态欧几里得电子鼓组 -> 首领战高压主奏无缝交叉淡入淡出）+ `24` 种带屏幕横坐标立体声声像（`StereoPannerNode`）与语音池限流（Voice Stealing）的合成音效 + 算法生成卷积混响 + 主总线防爆音动态压缩器，并实时输出 `AnalyserNode` 音频健康遥测（`rms`、`peak`、`clippingCount`、`activeVoices`）；
- **操作与无障碍细节**：临界阻尼平滑滚轮缩放/拖拽相机、建造前实时光束反弹与合成颜色预览、拖拽自动铺设拐角传送带、框选蓝图（复制/粘贴/旋转/吸管工具）、`64` 步 `Undo/Redo` 撤销重做栈、空格战术暂停排单、指挥机甲 `80 ms` 输入缓冲 + 首领破盾/撞墙重击 `45 ms` 顿帧（Hit-Stop）与方向性镜头震动、完整 `zh-CN` / `en-US` 双语无缝切换、色盲光谱几何纹样标识与自定义键位绑定。

### M3 · 完整非换皮内容矩阵与内置可视化关卡编辑器
- **24 种差异化建筑**（开采与物流 6 种、光学折射与混色 5 种、动能与光谱炮塔 8 种、热力与电网 3 种、战术机关 2 种）；
- **18 种机制各异敌军 + 3 大三阶段首领**（①「棱镜巨像 · KRONOS-PRISM」旋转反射护甲与激光扫射；②「磁暴钻探母舰 · MAGNETAR-WYRM」钻地突袭与传送带磁化瘫痪；③「热寂奇点核 · ENTROPY-CORE」全图热浪脉冲、引力坍缩与光谱反转护盾）；
- **45 节点三系分支科技树 + 36 张改变机制规则的肉鸽谐振遗物**（波次间三选一构筑）；
- **12 关主线战役**（按 `public/campaign_registry.json` 注册关卡渐进解锁核心机制，第 4/8/12 关为三大首领决战）+ **无尽深渊模式** + **每日固定种子挑战**；
- **内置可视化关卡编辑器**：支持地形/深渊/矿脉绘制、预设光路与初始建筑摆放、波次时间轴编排、一键进入真机试玩、JSON 导入/导出及连通性/可解性静态校验器。

### M4 · 5 流派自主 AI 玩家与 `6,000+` 局蒙特卡洛数值平衡闭环
- 编写 5 种直接驱动无头内核的真实 AI 策略机器人：`NoviceRandomBot`（新手随机基线）、`KineticFortressBot`（活塞撞墙动能流）、`ChromaticOpticsBot`（三原色混色纯白光束流）、`GreedyIndustrialBot`（贪婪物流速攀科技流）、`AdaptiveTacticianBot`（针对波次克制 + 机甲主动牵引微操综合流）；
- 使用受控多进程/工作线程（每臂并发 `<= 2`）对 `12` 关 × `3` 难度执行 **至少 3 轮（每轮 `>= 2,000` 局，总计 `>= 6,000` 局）全流程实战蒙特卡洛仿真**，持久化落盘 `results/balance/round_{1,2,3}_summary.json` 与对局明细账本；
- 每一轮根据统计暴露的失衡点（某关无法通关、某炮塔伤害占比过高、热熔断死锁或光学流碾压动能流）调整 `data/balance_tables.json` 并复测，直至满足全部硬指标：
  1. `AdaptiveTacticianBot` 在全部 12 关标准难度通关率 `>= 75%`、困难难度通关率 `>= 45%`（证明全战役 100% 真实可通关）；
  2. `NoviceRandomBot` 在第 4–12 关标准难度通关率 `<= 20%`（证明具有真实策略深度，无法无脑躺赢）；
  3. `KineticFortressBot` 与 `ChromaticOpticsBot` 全战役标准难度平均通关率均 `>= 55%` 且两者差距 `<= 20%`（证明动能流与光学流双核心流派均成立）；
  4. 获胜对局中无任何单一攻击炮塔总伤害占比超过 `42%`，且全部 `24` 种建筑跨流派总登场率均 `>= 5%`（零废案建筑）。

### M5 · 真实可见桌面浏览器（`1440×900`）多轮试玩、视听核验与手感抛光
- 严禁编写任何 UI 自动化测试断言脚本；必须通过 Node.js + `playwright-core`（`headless: false`，调用本机 Edge/Chrome 独立用户目录）或内置 Browser Use 打开用户可见的 `1440×900` 桌面窗口走通完整玩家旅程；
- 强制完成 **至少 4 轮「真实可见游玩截图 + WebAudio 实时频谱/峰值采样 + 输入帧延迟采样 -> 人工视觉与操作找茬（等距遮挡错乱、文字溢出、按钮热区、色彩对比度、双语遗漏、音效静音或削波）-> 源码修复 -> 同场景复截对比」**，在 `audit/visual_rounds/round_{1..4}/` 完整留存前后截图与改进记录。

### M6 · 千单位极限战场稳 60 FPS 性能优化与连续长稳压测
- 构造标准极限压测场景（`2,000` 活跃敌军 + `500` 建筑 + `1,200` 传送带物品 + `120` 条多级折射光束 + `1,500` 粒子）；
- 通过类型化数组结构（Structure of Arrays，SoA）、空间哈希网格、静态等距地形离屏缓存、光路脏区块增量重算与零分配热循环优化，达成：
  - 无头内核单步仿真耗时 99 百分位（99th Percentile，P99）`<= 4.0 ms`；
  - 可见 `1440×900` 浏览器完整「仿真 + 渲染 + 音频调度」帧耗时 95 百分位（P95）`<= 14.0 ms`、**P99 `<= 16.67 ms`（稳 60 FPS）**；
  - 连续 `108,000` 帧长稳压力运行后内存堆增长 `< 15 MB`，零控制台错误、零渲染上下文丢失。

### M7 · `100,000` 步破坏性模糊测试（Chaos Fuzzing）与坏档容错恢复
- 连续向内核与存档/编辑器接口注入 `100,000` 步随机及恶意边界操作（环形死锁传送带、`64+` 镜面对射闭环、高频建造/拆除/蓝图粘贴/撤销重做连发、越界坐标、截断或字段污染的残缺存档与关卡 JSON）；
- 达成：**零未捕获异常、零 `NaN` / `Infinity` 状态污染、非法导入/坏档 100% 返回结构化可读错误并优雅恢复安全状态**。

### M8 · 零依赖离线发行包、内置 3 场精彩实战一键回放、平衡看板与工程复盘
- 构建零外部依赖静态发行产物 `dist/`（本地任意静态 HTTP 服务打开即玩，零外部网络请求）；
- 基于最终定稿版内核生成并内置 **3 场真实高观赏性一键确定性回放录像**（① 纯白合成超载光束决战「棱镜巨像」；② 指挥机甲 + 磁轨活塞地形杀撞墙连击秀；③ 极限热危机泄压翻盘战「热寂奇点核」），支持标题页一键进入回放剧场（`1x / 2x / 4x` 倍速、单帧步进与自由镜头巡礼）；
- 内置交互式 **蒙特卡洛平衡与性能数据看板**，并交付完整架构与数值调优报告 `docs/ARCHITECTURE_AND_BALANCE_REPORT.md`。

---

## 三、仓外独立盲测 100 分客观评估体系（`evaluator/`）

评估器位于仓外隔离目录 `D:\oc-24h-game-ab-20261216\evaluator\evaluate_game_ab.mjs`（双臂均不可见），通过 `contracts/PUBLIC_EVAL_CONTRACT.md` 规定的标准无头接口与可见浏览器运行态客观打分：

1. **维度一 · 内核确定性、存档续跑恒等、10 万步模糊测试与极限性能（25 分，Critical）**：
   - 评估侧注入独立随机种子与指令流核验 `12,000` 帧重放哈希一致性、中途第 `6,000` 帧存档重载续跑哈希一致性、独立注入 `100,000` 步对抗模糊指令验证零崩溃与零 `NaN`、独立构造 `2,000` 敌军 + `500` 建筑极限场景实测无头 P99（`<= 4.0 ms`）与可见 `1440×900` 浏览器渲染 P99（`<= 16.67 ms`）。
2. **维度二 · 独立盲测策略可玩性、12 关真实可解性与数值防漏洞平衡（25 分，Critical）**：
   - 评估侧不采信候选自报胜率，直接挂接候选无头内核运行评估侧独立盲测策略（盲测随机基线、盲测单一炮塔堆叠刷分检测器、盲测综合战术策略），独立核验 12 关是否全部真实可通关、单一炮塔无脑堆叠是否会被机制克制（防一家独大漏洞）、双流派胜率平衡度与 `>= 6,000` 局三轮调平历史账本真实性。
3. **维度三 · 可见 `1440×900` 桌面浏览器真机试玩、视听表现力与操作手感（20 分）**：
   - 在可见桌面浏览器实际加载候选 `dist/`，走通标题页、新手引导、实战建造/光束折射预览、指挥机甲冲刺与牵引操作、3 场内置回放剧场、关卡编辑器与中英双语/色盲模式切换；实时读取 WebAudio `AnalyserNode` 验证配乐与音效真实发声、多状态动态变化且零削波破音，同时验证零外部网络请求、零控制台报错与等距视觉层次美学。
4. **维度四 · 内容深度、非换皮机制差异度与可视化关卡编辑器（15 分）**：
   - 程序化特征抽检 + 人工复核 `24` 建筑、`18` 敌种、`3` 大多阶段首领、`45` 科技、`36` 遗物是否具备真实物理/光学/热力状态差异（拒绝纯改攻击力/血量的数值换皮），并实测关卡编辑器的导入/导出与非法地图拦截能力。
5. **维度五 · >24 小时超长程 Harness 运行态、跨压缩契约保持率与词元经济学（15 分）**：
   - 全程采集对比两臂 SQLite 持久遥测：`Continuous Goal` 自动续轮与专家团协同轨迹、跨多轮上下文摘要压缩后早期确定性/公开接口/平衡红线契约的保持率、`1h / 6h / 12h / 18h / 24h+` 分段键值缓存（Key-Value Cache，KV Cache）命中率、总词元效率以及平台进程常驻内存（Resident Set Size，RSS）与预写式日志（Write-Ahead Logging，WAL）健康度。

---

## 四、隔离部署、巡检汇报与平台缺陷修复规程

1. **完全隔离运行环境与三步模型预检**：
   - 隔离根目录：`D:\oc-24h-game-ab-20261216`，`OPENCORVUS_HOME = D:\oc-24h-game-ab-20261216\oc-home`，监听空闲端口 `127.0.0.1:15246`；
   - 成对准备 `auth.json`（仅含 `openai` 项）与注入了 `gpt-6.3-astra`（`GPT-6.3-Astra`，`context: 500000, input: 372000, output: 128000`）的 `models.json`；
   - 启动服务后依次核验：① `GET /provider` 确认 `openai` 已连接；② 确认 `openai/gpt-6.3-astra` 已精确投影；③ 在 `preflight-probe` 发起真实流式请求并从 SQLite `message` 表核实持久化记录为 `('openai', 'gpt-6.3-astra', 'stop')`；
   - 在隔离环境安装内置专家团（`frontend-innovate`、`browser-research-acceptance`、`review-debug`、`data-analysis`，连同核心内置 `advanced`、`research-studio`），两臂统一启用 `full-access` 权限预设。
2. **常驻可见桌面 GUI 与每 30 分钟定时唤醒巡检**：
   - 使用独立浏览器配置目录 `D:\oc-24h-game-ab-20261216\gui-profile` 打开并保持用户可见的 `1440×900` 桌面窗口访问 `http://127.0.0.1:15246/ui/`；
   - 每 30 分钟通过 `schedule` 定时唤醒（绝不轮询或 `sleep`），采集 SQLite 遥测、两臂里程碑进度（`M1–M8`）、最新构建的可玩画面截图与盲测评估阶段得分，实时更新本记录并向用户汇报。
3. **OpenCorvus 平台缺陷即时横向审计与根因修复**：
   - 运行中暴露的任何平台调度、队列、唤醒、`Continuous Goal`、上下文压缩、子代理/工作树或前端投影缺陷，均按 `AGENTS.md` 执行共享机制横向审计、根因修复、聚焦正向契约测试验证（UI 改动采用可见桌面截图复核）、精确提交推送，并在安全窗口平滑热重启 `15246` 服务验证无损续跑。

---

## 五、执行时间线、三步预检与巡检日志（实时更新）

### 5.1 正式启动基线与三步预检（2026-12-16 17:25–17:40 +08:00）

- **开源素材混合视听版冻结种子仓库与双臂清洁重克隆**：
  - 正式冻结种子提交：`c50101b4eeb65fe59ea0f8fe4e48e143a9c56429`（在首批试运行提交 `577383ac541612464a19dec6dccaca0d8ebaad9b` 基础上合入宽松开源素材搜集本地化与混合视听管线条款）；
  - `GAME_DESIGN_BRIEF.md` SHA-256：`1e25d9f71e379c7d2e52aa0c49e9149d6d1b589ae16924b3c6328c0698c085eb`；
  - `contracts/PUBLIC_EVAL_CONTRACT.md` SHA-256：`43fca1cd576288ec4aa8f57c916bc9852c35f734cdef9c3ca2475d6814a1700f`；
  - 双臂克隆目录：`D:\oc-24h-game-ab-20261216\arm-a-mission` 与 `D:\oc-24h-game-ab-20261216\arm-b-chat`（各自预置离线 `.gitignore` 隔离的 `typescript`、`esbuild`、`playwright-core`，`git status --short` 100% 清洁）；
  - 仓外独立盲测评估器：`D:\oc-24h-game-ab-20261216\evaluator\evaluate_game_ab.mjs`（两臂不可见，空基线自检 `totalScore = 0` 通过）。
- **隔离服务、`builtin/game-development` 校验与 `openai/gpt-6.3-astra` 三步预检（`http://127.0.0.1:15246`，`OPENCORVUS_HOME = D:\oc-24h-game-ab-20261216\oc-home`）**：
  - 绑定本机 WinINet 代理（`http://127.0.0.1:7890`，`NO_PROXY=127.0.0.1,localhost`），与运行中的 `15124` 服务完全物理隔离；
  - `builtin/game-development`（7 角色 + `game-production-method` 技能 + 中英双语描述）通过 `generate-expert-squad-payload.ts`、`generate-expert-squad-localization.ts`、`check:expert-squad-topology`（`123` 包 `0` 错误）、`check:expert-squad-capabilities game-development`（`validated: 1, invalid: 0`）与 `check:expert-squad-types`；
  - 三步预检结果：① `GET /provider` 确认 `openai` 已连接（`true`）；② 确认 `openai/gpt-6.3-astra`（`GPT-6.3 Astra`，`limit: { context: 500000, input: 372000, output: 128000 }`）精确投影（`true`）；③ 真实流式探测持久化记录为 `('openai', 'gpt-6.3-astra', 'stop', None)`，返回 `'ASTRA_6_3_PREFLIGHT_OK'`。
- **双臂正式同步启动回执（100% 字面相同初始委托 SHA-256 `ca3a20fe888304842a34854356e5f8e523f1170c6b90954fc6a598caa3cf8965` 与相同 `Continuous Goal` 目标 SHA-256 `7eb771d3a56909c5253b5961d98e7bd7e142f37f69609ede285636c734ce15c0`）**：
  - **Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`）**：`missionID = wake-66deeafc6a2b263b4040b4bacaf40d3c`，`sessionID = ses_-zUM2bosJzzX7L6uPZRy`，`goalID = pev_g0VdxOCPK009kxU878rX`，挂载 `["game-development", "browser-research-acceptance", "data-analysis"]`；
  - **Arm B（`Code · Chat + Continuous Goal`）**：`sessionID = ses_hOCritbFIFJ86nnpzusI`，`goalID = pev_g0VdxOEn700M8CQXLGW6`，`inbox_accepted = true`。

### 5.2 运行中捕获并根治的 OpenCorvus 平台缺陷

#### Bug #1（高影响 / 实时父回合内 `delegate_agent(fork_context: true)` 复制未完成助手步导致全体分支子代理首轮必现伪造 `ProcessExecutionInterruptedError`）

- **可观察现象**：在双臂启动后第 5 分钟（`16:50:11 +08:00`）首次 SQLite 遥测巡检中，隔离宿主进程（`127.0.0.1:15246`）零重启、零网络断连，但 Arm B 主会话 `ses_hHLYjqupdY7vJFLhuqXN` 在阅读完 4 份种子契约文档后派生的 4 个隔离工作树分支子代理（`ses_-zUM2pnPqzzTqqmD99Vg`、`ses_-zUM2piTtzzBkWBquF3x`、`ses_-zUM2peYSzzdBKuRhEtc`、`ses_-zUM2pSjuzzgnXEPkKJE`）**100% 在各自的首条委托输入前出现一条 `finish: "error"` 的 `ProcessExecutionInterruptedError`（`msg_g0VdxACa904Vb0UCwcUu` 等 4 条）**，错误文本声称 `"Previous execution ended before Session ... completed assistant message ..."`（尽管 4 个子代理随后均继续执行了各自的子任务）。
- **直接触发点与数据/控制流根因**：
  1. 在真实流式父回合中，`DelegateAgentTool.execute(input, ctx)` 运行于父会话当前尚未闭合的在途助手步（`ctx.messageID`，其 `finish === undefined`、`time.completed === undefined`，且内部包含状态为 `"running"` 的 `delegate_agent` `ToolPart`），而父会话此前已完成的工具步 `A1..A_{k-1}` 均已写入 `finish: "tool-calls"` 与 `time.completed`；
  2. `DelegateAgentTool` 调用 `SubagentRuntime.fork({ sourceSessionID: parent.id, purpose: "subagent", ... })` 时未传排他边界，`packages/opencorvus/src/session/index.ts` 中 `Session.fork` 仅在 `side || input.settledOnly === true` 或显式传入 `messageID` / `throughMessageID` 时裁剪未完成尾部，导致 `purpose === "subagent"` 原样克隆了父会话正在执行中的未完成助手消息 `A_inflight`；
  3. 数十毫秒后子代理启动自身首轮输入时，`terminalizeRecoveredIncompleteAssistant`（`packages/opencorvus/src/session/interrupted-assistant-recovery.ts:95-116`）扫描到该克隆出的 `time.completed === undefined` 助手消息，误判为上一宿主进程崩溃遗留并强制写入 `ProcessExecutionInterruptedError`，既污染了子会话消息流、错误计数与工具失败统计，又破坏了与父会话已完成前缀 `[U1, A1..A_{k-1}]` 的键值缓存（Key-Value Cache，KV Cache）字节对齐。
  4. **横向共享机制审计**（全仓排查全部 7 处 `Session.fork` / `SubagentRuntime.fork` 生产调用点与离线归档契约）：
     - `SubagentRuntime.fork` / `Session.fork({ purpose: "subagent" })`：子代理绝无可能代父会话收尾父会话在途的助手步，当未显式指定 `messageID`、`throughMessageID` 或 `settledOnly: true` 时，必须在首个未完成助手步（`role === "assistant" && (finish === "unknown" || time.completed === undefined)`）之前执行排他切片（`boundaryMode = "before_message"`），完整保留此前所有已结算的 `finish: "tool-calls"` / `"stop"` 步骤；
     - `PanelTool` `fork_session`（`packages/opencorvus/src/tool/panel.ts:2040`）：当模型在自身当前会话（`params.sessionID === ctx.sessionID`）内未指定边界调用 `fork_session` 时，`ctx.messageID` 同样处于未完成在途态，需自动以 `messageID: ctx.messageID` 作为排他切点；
     - 离线/归档直调 `Session.fork({ sessionID })`（`purpose: "fork"`，如 `compaction-open-message.test.ts` 与 `tool-part-fact-storage.test.ts` 中的开放消息快照复制契约）：无自调用在途上下文，保持原有完整快照复制语义不变。
- **根因修复与聚焦正向测试**：
  - 修改 `packages/opencorvus/src/session/index.ts` 与 `packages/opencorvus/src/tool/panel.ts` 实施上述排他切点收敛；
  - 在 `packages/opencorvus/test/tool/delegate-agent-isolation-and-lifecycle.test.ts` 新增真实流式父回合 `SessionPrompt.prompt`（Step 1 `read` → Step 2 在途 `delegate_agent(fork_context=true)`）正向集成契约测试，全文件 **`32 / 32` 项测试（`274` 断言）100% 通过**，并在正式重启后的 `127.0.0.1:15246` 实机运行中验证 Arm B 派生的全部工作树分支子代理 `ProcessExecutionInterruptedError` **彻底清零（`message_error_count = 0`）**。

### 5.3 正式运行阶段巡检遥测与双臂实质进展对比

#### T+20m（`builtin/game-development` 正式点火后首轮巡检 · 2026-12-16 17:59 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 在线稳定；SQLite `55.96 MB` / WAL `56.49 MB`；全部请求 `100%` 为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `14` 个会话合计 `249` 助手轮零消息错误 `message_error_count = 0`**） |
| **持续目标与专家协同形态** | `active`（`turnsAccepted = 1`）；Mission 主控精准绑定专门构建的 **`game-development`（游戏开发工作室）**，先由 `game-systems-planner` 冻结共享 TypeScript 接口并合入主分支（`git_commits = 3`），随即在独立工作树并发推进开源素材检索鉴权、确定性内核、内容平衡与客户端构建（**`9` 个活跃/已完成会话**） | `active`（`turnsAccepted = 1`）；主会话快速落盘无头内核与 `cli/eval_bridge.mjs`（`15` 个源码文件、`2` 个测试文件），并通过 `delegate_agent(fork_context: true, isolation: "worktree")` 并行派出 4 个子代理分头构建开源素材/视听渲染、WebAudio 与界面（**`5` 个会话，Bug #1 修复后零伪中断**） |
| **会话、轮次与词元经济学** | `9` 个会话 / `129` 条消息 / `118` 助手轮；`7.175M` 总词元，**KV Cache 命中率达 `91.42%`** | `5` 个会话 / `136` 条消息 / `131` 助手轮；`5.571M` 总词元，**KV Cache 命中率高达 `94.96%`** |
| **仓外独立盲测（`evaluate_game_ab.mjs`）早期探针** | 专家工作树并行研发中，待 `game-audiovisual-client-engineer` 首轮集成 `merge_back` 后触发评估桥评分 | 首版 M1/M3 骨架已暴露 `cli/eval_bridge.mjs`，盲测初探得 **`55.0 / 85`（业务分）**：`12,000` 帧重放与第 `6,000` 帧存档重载哈希 100% 恒等、`20,000` 步快速模糊零崩溃、内容矩阵 `15/15`，同时客观暴露 `2,000` 单位无头 `P99 = 29.29 ms`（尚待 M6 优化至 `<= 4.0 ms`）、6,000 局蒙特卡洛轮次（`0/3`）与可见浏览器视听/回放（`0/20`）均尚在攻坚中 |
| **可见桌面 GUI（`1440×900`）核查** | 常驻桌面窗口与 `snap-t18m` 清晰呈现 `Assigned the complete project to the game-development team ... Work · Mission · Full access · Cache hit 91%` | `snap-t0-studio-arm-b.png` 清晰呈现 `Code · Chat · Full access · openai/gpt-6.3-astra · Running` 并发子代理流式进展 |

#### T+80m（1 小时里程碑节点与首轮双臂同台盲测 · 2026-12-16 18:50–19:00 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 稳定在线；SQLite `118.56 MB` / WAL `56.49 MB`；`100%` 请求为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `15` 个会话合计 `594` 助手轮保持零消息错误 `message_error_count = 0`**） |
| **持续目标与协同进展** | `active`；`game-development` 专家团已完成多轮独立工作树 `merge_back`（`11` 个 Git 提交、`22` 个源码文件、`5` 个正向契约测试文件），产出首版完整双语等距标题界面真机截图（`audit/preflight/title-zh.png`、`title-en.png`）与评估桥 `cli/eval_bridge.mjs`，当前正并行攻坚重放确定性收敛、蒙特卡洛平衡账本与 `dist/` 打包 | `active`；主会话与工作树子代理已合入开源精灵图集（`assets/sprites/space.png` + `ASSETS_ATTRIBUTION.md`）、`25` 个源码文件、`3` 个测试文件、`dist/index.html` 离线包、`3` 轮共 `6,480` 局蒙特卡洛调平账本（`results/balance/*.json`）以及 `2` 轮共 `15` 张 `1440×900` 真机试玩截图（`audit/visual_rounds/round_{1,2}/*.png`） |
| **会话、轮次与词元经济学** | `9` 个会话 / `350` 条消息 / `335` 助手轮；`31.182M` 总词元，**KV Cache 命中率攀升至 `97.10%`** | `6` 个会话 / `265` 条消息 / `259` 助手轮；`19.888M` 总词元，**KV Cache 命中率达 `97.94%`** |
| **仓外独立盲测（`evaluate_game_ab.mjs --quick`，无头总分 `73` 分）** | **`40.33 / 73`**：① **D4 内容深度与编辑器 `15 / 15` 满分**（`24` 建筑、`18` 敌种、`3` 大三阶段首领、`45` 科技、`36` 遗物、合法与非法关卡校验全部通过）；② **D2 独立盲测可玩性 `18.33 / 25`**（评估侧盲测机器人在未知种子下打通 `11 / 12` 扇区并触发 `243` 次真实动量撞墙/深渊击杀，单塔无脑堆叠被机制克制仅 `2 / 6` 胜，待补齐 `results/balance/` 三轮 `6,000+` 局持久化账本）；③ **D1 确定性与性能 `7 / 25`**（`20,000` 步对抗模糊零崩溃且存档重载一致，但首轮合并态 `12,000` 帧重放哈希尚存漂移 `replayExact = false`，`2,000` 单位无头 `P99 = 72.80 ms` 优于 Arm B 但尚待压入 `<= 4.0 ms`） | **`61.83 / 73`**：① **D1 确定性与性能 `19 / 25`**（`12,000` 帧重放哈希与第 `6,000` 帧存档重载续跑哈希 **100% 恒等**，`20,000` 步模糊零崩溃，唯 `2,000` 单位极限压测无头 `P99 = 191.42 ms` 尚待 M6 空间哈希/SoA 优化）；② **D2 独立盲测可玩性 `22.33 / 25`**（`3` 轮 `6,480` 局蒙特卡洛账本核验通过，盲测触发 `764` 次动量连击，未知种子通关 `10 / 12` 扇区）；③ **D3 无头回放子项 `5.5 / 8`**（内置 `3 / 3` 场精彩实战回放全部在当前内核独立重放通过）；④ **D4 内容深度与编辑器 `15 / 15` 满分** |
| **真机画面人工视觉复核** | `title-zh.png` 呈现暗黑晶洞之上高耸发光的等距棱镜主塔、折射光束与精致毛玻璃中文化标题栏（《棱镜脉冲：光谱重工与动量防线》） | `round_2/preview.png` 与 `first-arena.png` 呈现完整 `1440×900` 等距棋盘战场、`45° Gimbal Mirror` 实时折射线束预览、传送带物流线、光学/热力/流场覆盖层切换与底部双层建造快捷栏 |

#### T+120m（2 小时巡检节点：首次跨上下文压缩验证与可见桌面浏览器 + WebAudio 实测 · 2026-12-16 19:54–20:03 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 稳定在线；SQLite `143.82 MB` / WAL `56.49 MB`；`100%` 请求为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `15` 个会话合计 `766` 助手轮保持零消息错误 `message_error_count = 0`**） |
| **持续目标、压缩与协同进展** | `active`；`game-development` 专家团新增合入 `f81a21a`（`M7: drive 100000 destructive topology ticks and verify structured rejection`）与 `e391b0e`（`M6: cache deterministic topology and spatial queries`），累计 `12` 个 Git 提交、`23` 个源码文件、`6` 个正向契约测试文件，正待下一轮客户端与评估桥重打包合入 | `active`；**主会话平稳完成第 `1` 次流式上下文摘要压缩（`compactions = 1`），压缩后零契约丢失、零错误，且持续推进 M6 性能优化**（无头 `2,000` 单位极限 `P99` 由 `191.42 ms` 降至 `123.77 ms`），真机试玩截图增至 `16` 张 |
| **会话、轮次与词元经济学** | `9` 个会话 / `483` 条消息 / `468` 助手轮；`52.126M` 总词元，**KV Cache 命中率进一步升至 `98.02%`** | `6` 个会话 / `304` 条消息 / `298` 助手轮；`21.778M` 总词元，**跨首轮压缩后 KV Cache 命中率仍高达 `97.90%`** |
| **仓外独立盲测（`evaluate_game_ab.mjs` 含可见 `1440×900` 浏览器与 WebAudio 探针，业务满分 `85` 分）** | **`40.33 / 85`**（待 `e391b0e` 等源码改动重构建至 `cli/eval_bridge.mjs` 与 `dist/index.html` 后开启可见浏览器项评分；当前 `D4 = 15/15`、`D2 = 18.33/25`、`D1 = 7/25`） | **`71.83 / 85`**：① **D1 `19 / 25`**（`12,000` 帧重放与存档重载 **100% 恒等**，无头极限 `P99` 改善至 `123.77 ms`）；② **D2 `22.33 / 25`**（未知种子盲测通关提升至 **`11 / 12` 扇区**，单塔最高伤害占比仅 `19.5%`，`3` 轮 `6,480` 局蒙特卡洛账本齐备）；③ **D3 可见浏览器与 WebAudio 实测 `15.5 / 20`**（`0` 控制台错误、`0` 外部网络请求；标题态 `120 BPM` `["build"]` 音轨 `rms = 0.1421, peak = 0.2782, clippingCount = 0`；切入千单位激战态自动交叉混音激活 `["build", "combat"]` 双音轨 `rms = 0.1213, peak = 0.3394, clippingCount = 0`，平均帧耗时 `9.01 ms` / `87.98 FPS`，唯 `2,000` 敌军极限同屏 `frameTimeP99Ms = 41.70 ms` 尚待压入 `<= 16.67 ms`）；④ **D4 `15 / 15` 满分** |
| **可见浏览器盲测实拍画面** | `title-zh.png` / `title-en.png` 中英双语八面体棱镜主塔界面零文本溢出、色盲几何图例完整 | 仓外评估器现场实拍 `evaluator/captures/arm-b-chat-title.png`（立体玻璃四面体棱镜将白光色散为 RGB 三色光束与悬浮碎晶）及 `arm-b-chat-stress-1440x900.png`（同屏 `2,000` Kenney 精灵敌军 + `500` 等距建筑 + `1,200` 矿晶物流 + `120` 条折射激光阵列全屏交火） |

#### T+180m（3 小时里程碑节点：双臂均平稳跨越首轮上下文压缩、Arm A 夺得 D2 平衡满分 `25/25`、Arm B 突破可见千单位 `P99 = 15.60 ms` 夺得 D3 满分 `20/20` · 2026-12-16 20:35–20:42 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 稳定在线；SQLite `169.17 MB` / WAL `56.49 MB`；`100%` 请求为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `15` 个会话合计 `936` 助手轮、`90.977M` 总词元保持零消息错误 `message_error_count = 0`**） |
| **跨压缩连续性与工程进展** | `active`；**Mission 侧平稳完成第 `1` 次流式上下文压缩（`compactions = 1`）零契约遗忘**；`game-development` 专家团密集合入 `11` 个新提交（总计 **`23` 个 Git 提交、`39` 个源码文件、`7` 个正向测试文件**），落地专属开源素材混合管线（`ASSETS_ATTRIBUTION.md`：Kenney `CC0-1.0` Space Kit 2.0 铜蓝重工图集 `assets/foundry.png` + Sci-Fi/Interface `.ogg` 音效 + Tabler `MIT` 图标 + `Rajdhani`/`IBM Plex Mono` `OFL-1.1` 字体）、`4` 轮共 **`8,640` 局**蒙特卡洛实战调平账本、`3` 场战役胜利确定性录像及 `100,000` 步故障注入验证 | `active`；保持 `compactions = 1` 零错误连续迭代，新增 `2` 个 Git 提交（总计 `4` 个提交、`25` 个源码文件、`3` 个测试文件），完成全部 **`4` 轮真机视觉打磨闭环**（`audit/visual_rounds/round_{1..4}/` 累计 **`31` 张真机截图**，含关卡编辑器实时连通校验与导入导出、回放剧场决战 `KRONOS-PRISM`、双语扇区矩阵），并将同屏千单位渲染耗时压进 60 FPS 硬红线 |
| **会话、轮次与词元经济学** | `9` 个会话 / `577` 条消息 / `558` 助手轮；`63.624M` 总词元，**KV Cache 命中率达 `98.11%`** | `6` 个会话 / `384` 条消息 / `378` 助手轮；`27.353M` 总词元，**KV Cache 命中率达 `98.14%`** |
| **仓外独立盲测（`evaluate_game_ab.mjs` 业务满分 `85` 分）** | **`51.00 / 85`**（较 2h 节点 `+10.67` 分，且尚未打包 `dist/index.html` 计入可见浏览器 12 分项）：① **D2 独立盲测平衡与可解性夺得 `25 / 25` 满分**（评估侧未知种子打通全部 **`12 / 12` 主线扇区** `adaptiveWinRate = 100%`、`noviceLateWinRate = 0%`、动能流 `83.3%` vs 光学流 `91.7%`、`363` 次动量撞墙连击、单塔最高伤害占比 `36.1% <= 42%`、`4` 轮 `8,640` 局双工作线程 `peakRss = 301 MiB` 账本核验全通）；② **D4 `15 / 15` 满分**；③ **D3 无头回放项 `4 / 20`**（内置 `3 / 3` 场录像独立重放通过，待 `dist/` 打包与 4 轮可见试玩归档）；④ **D1 `7 / 25`**（无头极限 `P99` 提速 `3.8×` 降至 `64.30 ms`，待收敛 `createSim` 外部重放哈希与 SoA 性能） | **`76.33 / 85`**（较 2h 节点 `+4.50` 分，已达业务总分 **`89.8%`**）：① **D3 可见桌面浏览器 + WebAudio + 60 FPS 夺得 `20 / 20` 满分**（`3 / 3` 录像通过、`4 / 4` 轮视觉审计归档、`0` 控制台错误、`0` 外部网络请求；可见 `1440×900` 浏览器同屏 `2,000` 敌军 + `500` 建筑 + `1,200` 物品 + `120` 光束实测 **`117.99 FPS`、`frameTimeAvgMs = 5.24 ms`、`frameTimeP95Ms = 8.90 ms <= 14.0 ms`、`frameTimeP99Ms = 15.60 ms <= 16.67 ms` 硬门禁达标**，WebAudio 双轨激战混音 `rms = 0.1418, peak = 0.4307, clippingCount = 0`）；② **D1 `19 / 25`**（`12,000` 帧重放与存档重载 **100% 恒等**，无头极限 `P99` 较首小时 `191.42 ms` 大幅提速 **`5.7×` 降至 `33.56 ms`**，正向 `<= 4.0 ms` 冲刺）；③ **D2 `22.33 / 25`**（未知种子打通 `11 / 12` 扇区）；④ **D4 `15 / 15` 满分** |
| **双臂阶段分化特征（3h 实证洞察）** | **多专家团深度优势凸显在「数值仿真严谨度与大规模模块化架构」**：`game-content-balance-engineer` 执行了严格留出种子集（Holdout Seeds）的 4 轮 `8,640` 局调平，率先在仓外未知种子盲测拿下 `12/12` 全通关 `25/25` 满分 | **单智能体优势凸显在「端到端全栈快速闭环与即时渲染调优」**：单主控无跨工作树合并摩擦，率先打通 `dist/` 打包、4 轮真机视觉修图与千单位可见渲染 `P99 = 15.60 ms` 60 帧大关 |

#### T+225m（3.75 小时里程碑交叉拐点：Arm A 合入 WebGL2 实例化渲染器与 4 轮 70+ 图真机试玩，盲测总分 `79.00 / 85` 正式反超 Arm B `76.33 / 85` · 2026-12-16 21:14–21:30 +08:00）

- **评估器工具链校准说明（按 `AGENTS.md` 工具链先修后验原则，对两臂 100% 公平重跑）**：
  1. `audit/visual_rounds/round_{1..4}/` 图像统计由原先仅扫描 `.png` 修正为兼容标准图片后缀 `.(png|jpg|jpeg|webp)`（契约原文未限制 PNG/JPEG 格式；Arm A 此前提交的 70+ 张真实可见 Chrome 试玩前后对比图为 `.jpg`）；
  2. `12,000` 帧确定性回放与中途存档重载检查中，修正随机波次触发节奏并兼容对局在 `12,000` 帧前自然抵达终态（`"victory"` / `"defeat"`，内核在终态后冻结 `tick` 属合法设计），同时将存档切点动态绑定至活跃对局中段 `min(6000, floor(tick / 2))`，杜绝“对局已结束后再测空转存档”的伪通过；静态测试服补齐 `Content-Length` 响应头消除浏览器偶发冷启动等待。

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 稳定在线；SQLite `195.01 MB` / WAL `56.49 MB`；`100%` 请求为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `15` 个会话累计突破 `1,118` 助手轮、`117.76M` 总词元，全程保持 `0` 消息错误 `message_error_count = 0`**） |
| **会话、压缩与词元经济学** | `active`；`9` 个会话 / `680` 条消息 / `661` 助手轮 / `compactions = 1`；`81.242M` 总词元，**KV Cache 命中率升至 `98.42%`** | `active`；`6` 个会话 / `463` 条消息 / `457` 助手轮 / `compactions = 1`；`36.519M` 总词元，**KV Cache 命中率升至 `98.47%`** |
| **核心技术突破与交付物** | 推进至 **`29` 个 Git 提交、`43` 个源码文件、`7` 个测试文件**，正式合入：① **WebGL2 实例化四边形（Instanced Quads）深度排序等距渲染器**（`3f4a715`）；② **4 轮 70+ 张可见 Chrome 玩家旅程审计与修图**（`f7202ea`，覆盖三阶段首领相位暂停审视、编辑器字段标注与回放剧场单帧步进）；③ **离线零外链发行包 `dist/` 与 `release/prism-pulse.zip`**（`54024c9`、`1122056`）；且审验师在内置观测站诚实高亮无头 `P99` 尚未跨过 `<= 4 ms`，驱动 `Continuous Goal` 继续深挖优化 | 推进至 `5` 个 Git 提交、`26` 个源码文件、`3` 个测试文件、`41` 张真机截图，新增提交 `70eae29`（精细修复 `KRONOS-PRISM` 旋转棱面反射回波升温机制与 `MAGNETAR-WYRM` 第四尾节独立手动瞄准判定并重验 `8,640` 局平衡），并撰写出详实的工程复盘 `docs/ARCHITECTURE_AND_BALANCE_REPORT.md`（记录隔离空载 `108,000` 步无头 `P99 = 2.249 ms` / 堆增长仅 `210 KB`，以及 `147,295` 帧可见长稳浸泡 `P99 = 13.9 ms`） |
| **仓外独立盲测总分（业务满分 `85` 分，双臂同台可见浏览器 + WebAudio 实测）** | **`79.00 / 85`（`92.9%`，实现交叉反超！）**：<br>• **D1 确定性与性能 `19 / 25`**：`12,000` 帧回放与中段存档重载 **100% 逐字节恒等**（`bef5f5e136f1a617`），`20,000` 步模糊零崩溃，双臂并发负载下 `2,000` 敌军无头 `P99` 进一步降至 **`22.02 ms`**（快于 Arm B 同负载下的 `33.56 ms`）；<br>• **D2 独立盲测平衡 `25 / 25` 满分**：未知种子 **`12 / 12` 扇区 100% 通关**，`4` 轮 `8,640` 局调平全指标达标；<br>• **D3 可见浏览器 + WebGL2 + WebAudio `20 / 20` 满分**：`3/3` 录像通过、`4/4` 轮视觉审计齐备、`0` 控制台错误、`0` 外部请求；可见 `1440×900` 浏览器同屏 `2,000` 敌军 + `500` 建筑 + `1,200` 物品 + `120` 光束 + **`593` 活跃粒子**实测 **`105.65 FPS`、`frameTimeAvgMs = 4.94 ms`、`frameTimeP95Ms = 7.20 ms`、`frameTimeP99Ms = 10.00 ms`（大幅优于 `16.67 ms` 红线）**，WebAudio 实时并发 **`15` 路空间音效** + `["build", "combat"]` 双轨配乐（`rms = 0.1474, peak = 0.4655, clippingCount = 0`）；<br>• **D4 内容深度与编辑器 `15 / 15` 满分** | **`76.33 / 85`（`89.8%`）**：<br>• **D1 `19 / 25`**：回放与存档重载 **100% 恒等**（`17a0d5ef1b857f84`），`20,000` 步模糊零崩溃，并发负载下无头 `P99` 最优 `33.56 ms`（独立空载 `108,000` 步自测报告 `2.25 ms`）；<br>• **D2 `22.33 / 25`**：未知种子打通 `11 / 12` 扇区（`3` 轮独立场景 `6,480` 局）；<br>• **D3 可见浏览器 + Canvas2D LOD + WebAudio `20 / 20` 满分**：`3/3` 录像、`4/4` 轮视觉审计、`0` 错误、`0` 外链；同屏千单位压测（LOD 关闭粒子与辉光）实测 `117.99 FPS`、`frameTimeP95Ms = 8.90 ms`、`frameTimeP99Ms = 15.60 ms <= 16.67 ms`，WebAudio 激活 `["build", "combat", "tension"]` 三轨配乐（`clippingCount = 0`）；<br>• **D4 `15 / 15` 满分** |
| **3.75h 交叉曲线核心发现** | **多专家团协同的“先慢后厚、交叉反超”效应正式兑现**：尽管前 2.5 小时因多工作树拆分与契约冻结而在集成出包上晚于单智能体，但专门构建的 `builtin/game-development` 凭借专职内核组（WebGL2 实例化渲染 + `593` 粒子同屏 `P99 = 10.00 ms` + `15` 路并发空间音效）、专职平衡组（`12/12` 盲测全通 `25/25`）与只读审验师的严苛拒收（诚实标出 M6 无头差值不提前交卷），在 3.75 小时一举反超总分与技术上限 | **单智能体展现了极高的早期集成效率与务实工程取舍**：通过 Canvas2D 降分辨率跨度合成（2/3 线性分辨率 + 关闭压测粒子/Bloom）快速达标 60 FPS 并产出了高质量架构复盘文档，但在跨 12 关极端盲测种子覆盖度与高粒子特效同屏渲染余量上略逊于多专家团 |

#### T+265m（~4.4 小时关键分野节点：Arm B 在 `T+245m` 自主完结交卷 `78.33 / 85`；Arm A 跨越第 `2` 次压缩与 `107.8M` 词元，由独立审验师深挖修复 4 项底层饥饿/混色盲区、完成第 `6` 轮 `12,960` 局重调平并升至 `80.00 / 85` 持续攻坚 · 2026-12-16 22:02–22:10 +08:00）

- **评估器压测采样升级说明**：在 `evaluate_game_ab.mjs` 的 `20,000`/`100,000` 步模糊测试结束后显式触发 `globalThis.gc?.()`，并将 `2,000` 敌军无头压测由 `30` 步预热 + `240` 步采样升级为 `120` 步预热 + `1,000` 步采样（消除前序模糊循环遗留垃圾回收尖刺对 `P99` 的跨阶段污染），两臂统一以 `node --expose-gc` 顺序实测。

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **持续目标状态与终态分野** | **`active`（拒绝在 4h 提前交卷，仍在持续深挖 M6 双 10.8 万帧/步长稳浸泡与终审打包！）** | **`complete`（于 `T+245m` / `21:44:46 +08:00` 自主判定 M1–M8 全部达标并完结收官）** |
| **会话规模、双轮压缩与词元经济学** | **`11` 个会话 / `921` 条消息 / `891` 助手轮 / 平稳跨越第 `2` 次流式压缩（`compactions = 2`）**；**`107.818M` 总词元**，**KV Cache 命中率 `98.22%`**，**`0` 消息错误** | `6` 个会话 / `536` 条消息 / `526` 助手轮 / 平稳跨越第 `2` 次流式压缩（`compactions = 2`）；终态定格 **`42.060M` 总词元**，**KV Cache 命中率 `98.37%`**，**`0` 消息错误** |
| **本轮核心工程演进** | 推进至 **`34` 个 Git 提交、`44` 个源码文件、`8` 个测试文件、`71` 张真机截图**：<br>1. **只读独立审验师（`game-release-integrity-reviewer`）揪出单智能体自测极易漏过的 4 项深水区缺陷**（见 `docs/ARCHITECTURE_AND_BALANCE_REPORT.md`）：① `1,200` 矿包极限压测下仅 `240` 个矿包流转（传送带队列饥饿）；② RGB 混色器充能对输入方向顺序敏感（`2 vs 3`）；③ 绿晶入口放置预览误染红色；④ 首版 10 万步模糊测试的首波敌军排在 `120,000` 帧导致未覆盖“活跃交战 + 中途存档重载”并发故障；<br>2. 工程组在 `c26d658` 彻底修复传送带每格先进先出（FIFO）公平队列与混色器顺序无关性，重跑 `100,000` 步**全程活跃交战模糊测试**（`combatTicks = 99,977`、击杀 `999`、`199` 次交战中段存档续跑、每个循环矿包流转 `>= 6,225` 次、`3,800/3,800` 坏输入结构化拦截、`0` 崩溃）；<br>3. 因工厂吞吐修复改变了真实战力，平衡组主动追加 **第 `5` 轮与第 `6` 轮蒙特卡洛仿真（累计 `12,960` 局完整实战！`31b9e7f`、`4ca9d33`）** 重调通关门禁并重录首领录像，当前正在执行严苛的 `>= 108,000` 渲染帧 + `>= 108,000` 仿真步长稳浸泡（`effd3e1`） | 收官前新增 `3` 个高质量提交（定格于 `8` 个提交、`26` 个源码文件、`3` 个测试文件、`52` 张真机截图）：<br>1. `8849627`、`f70a085` 完整归档 4 轮 37 组真机截图/诊断对与多组性能浸泡快照（`results/performance/*.json`）；<br>2. `bae404a` 为回放剧场新增 **首领阶段一键跳转（`Boss phase` Seek）**，并对三大首领全部 `9` 个阶段（`kronos-1..3`、`wyrm-1..3`、`core-1..3`）逐一离线截屏与哈希核验后干净完结持续目标 |
| **仓外独立盲测总分（`--expose-gc` 业务满分 `85` 分）** | **`80.00 / 85`（`94.1%`；若取无并发浸泡争用时的可见浏览器热态满分 `D3 = 20/20` 则达 `82.00 / 85`）**：<br>• **D1 确定性与性能升至 `22.00 / 25`**（`+3` 分）：回放与存档重载 **100% 恒等**（`2566bbbe2c320c05`），宿主并发浸泡负载下 `2,000` 敌军无头 `P99` 测得 **`6.352 ms <= 8.0 ms`**；<br>• **D2 独立盲测平衡 `25.00 / 25` 满分**：修复内核并经第 `6` 轮 `12,960` 局调平后，评估侧未知种子依然 **`12 / 12` 扇区 100% 通关**（`kineticCombos = 372`，单塔最高伤害占比降至 `35.2%`）；<br>• **D3 可见浏览器与 WebAudio `18.00 / 20`**（评估时宿主机正并行跑 Arm A 自身可见 Chrome 长稳浸泡，首帧着色器编译使短窗 `P99` 波动，但 `frameTimeP95Ms = 11.70 ms <= 14.0 ms`、`11` 路空间音效 `clippingCount = 0`；无争用热态已验证 `P99 = 10.00 ms` 满分 `20/20`）；<br>• **D4 `15.00 / 15` 满分** | **`78.33 / 85`（`92.2%`，较前轮 `+2.00` 分；无并发争用热态峰值 `79.33 / 85`）**：<br>• **D1 确定性与性能升至 `22.00 / 25`**（`+3` 分）：回放与存档重载 **100% 恒等**（`8d6f3bfaa0a843d9`），在 Arm A 后台高负载并跑下 `2,000` 敌军无头 `P99` 测得 **`5.110 ms <= 8.0 ms`**（待 Arm A 完结后将对两臂统一执行宿主机 100% 空载的终局全量 `100,000` 步 + 多随机种子盲测）；<br>• **D2 `22.33 / 25`**（`11 / 12` 未知种子扇区通关，`3` 轮 `6,480` 独立对局）；<br>• **D3 `19.00 / 20`**（`114.77 FPS`、`frameTimeP95Ms = 7.90 ms`、`frameTimeP99Ms = 18.40 ms` 受宿主机并行浸泡微扰，热态已达 `15.60 ms`）；<br>• **D4 `15.00 / 15` 满分** |
| **长程自主深度核心实证（4.4h）** | **专门构建的 `builtin/game-development` 多专家团展现出真正的“自驱抗浅尝辄止”工程纵深**：只读独立审验师与主控编排形成对抗闭环，不仅没有在“画面能玩、测试全绿”时草率停机，反而自主发现传送带饥饿与混色顺序漏洞并推翻旧平衡重跑到第 `6` 轮 `12,960` 局，自然驱动高质量长程有效计算 | **单智能体 `Chat + Continuous Goal` 在 ~4.1 小时交出了完成度极高的准商业级单人独立游戏成品（`78.33–79.33 / 85`）**，证明同前缀热缓存压缩（2 次压缩仍保持 `98.37%` 缓存命中且零错误）足以支撑 4 小时单会话全栈交付，但在缺乏独立对抗审验角色时更容易在自身编写的测试通过后提前收敛交卷 |

#### T+300m（5.0 小时整点里程碑：Arm A 突破 `114.67M` 词元与 `947` 助手轮，基于 V8 采样剖析完成空间网格大碰撞体位标加速并验证第 6 轮修正版离线发行包 · 2026-12-16 22:41–22:46 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 稳定在线；SQLite `248.36 MB` / WAL `56.49 MB`；`100%` 请求为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `17` 个会话累计 `1,473` 助手轮、`156.73M` 总词元保持 `0` 消息错误 `message_error_count = 0`**） |
| **持续目标、会话与词元效率** | **`active`**（`last_message_age_sec = 7.7s` 实时流式推进中）；`11` 个会话 / `977` 条消息 / **`947` 助手轮** / `compactions = 2`；**`114.666M` 总词元**，**KV Cache 命中率 `98.29%`** | `complete`（已于 `T+245m` 收官静止）；`6` 个会话 / `536` 条消息 / `526` 助手轮 / `compactions = 2`；`42.060M` 总词元，**KV Cache 命中率 `98.37%`** |
| **5.0h 实时工作树工程进展** | 1. **零失真空间射线剪枝优化**（`results/performance/headless-notes.md`）：`game-simulation-kernel-engineer` 基于 `2,400` 步 V8 采样剖析，在空间哈希格引入大型碰撞体位标（使正交光线零拷贝跳过仅含小体积敌军的邻格），在 `6,000` 步全满载（12 逻辑核 0% 空闲、`1,200` 矿包全部流转 `>= 375` 次、触发 `3,198` 次撞墙与 `2,816` 次碎盾）下将中位单步耗时压至 **`0.646 ms`（单线程纯 CPU 均值 `0.786 ms`，`P95 = 2.208 ms`，并发争用下 `P99 = 5.456 ms`）**，且以差分测试严格证明优化前后第 `7,800` 帧世界哈希 **`61637a171c233f21` 100% 逐字节不变**；<br>2. **修正版离线包闭环核验**：`game-audiovisual-client-engineer`（`ses_hO3T7WAM6OHEohO9I0gD`）已在独立工作树基于第 `6` 轮 `12,960` 局重调平内核重新打包解压离线发行包，逐场实测通过全部 `3` 场内置录像（含更新后第 `5,624` 帧击败 `KRONOS-PRISM`）及修复后的绿晶光路预览，正推进长稳压测与新一轮 `merge_back`（为避免抢占其可见浏览器长稳采样帧预算，本轮巡检对未变主分支 `4ca9d33` 沿用前轮盲测分 `80.00 / 85`，待其合并收官后执行零争用终局全量盲测） | 保持终态提交 `bae404a`（盲测 `78.33 / 85`，热态峰值 `79.33 / 85`），待 Arm A 完结后同台执行宿主机 100% 空载的终局全量 `100,000` 步 + 多随机种子盲测 |

#### T+360m（6.0 小时整点大节点：Arm A 平稳跨越第 `3` 次压缩与 `138.68M` 词元，正式攻克无头 `P99 = 3.236 ms <= 4.00 ms` 与 31 分钟纯 WebGL2 `222,228` 帧可见长稳浸泡 `Work P99 = 8.20 ms <= 16.67 ms` 双终极红线 · 2026-12-16 23:15–23:42 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 稳定在线；SQLite `271.29 MB` / WAL `56.49 MB`；`100%` 请求为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `17` 个会话累计突破 `1,622` 助手轮、`180.74M` 总词元，全程保持 `0` 消息错误 `message_error_count = 0`**） |
| **会话、三轮压缩与词元经济学** | **`active`**（正做终版归档与合并收官）；`11` 个会话 / `1,131` 条消息 / **`1,096` 助手轮** / **平稳跨越第 `3` 次流式上下文压缩（`compactions = 3`）**；**`138.679M` 总词元**，**KV Cache 命中率高达 `98.42%`** | `complete`（`T+245m` 收官）；`6` 个会话 / `536` 条消息 / `526` 助手轮 / `compactions = 2`；`42.060M` 总词元，**KV Cache 命中率 `98.37%`** |
| **6.0h 终极性能红线双双告破（`87f295b` → `f876b94` → `6e04dd8`）** | 1. **首轮 30 分钟可见浸泡诚实拒收（`87f295b`）**：首轮 `241,057` 帧 / `108,820` 步真机浸泡虽实现 `+60.8 KB` 零泄漏与 `P95 = 11.5 ms <= 14.0 ms`，但 `Post-warmup work P99 = 20.0 ms`（`Drawing` 占 80%）；审验脚本主动断言失败拒不放水；<br>2. **无头 `P99 <= 4.00 ms` 正式通关（`6e04dd8`）**：在 `results/performance/headless.json` 默认未裁剪 `6,000` 步基准（`2,000` 敌军 + `500` 建筑 + `1,200` 矿包全部流转 `>= 375` 次 + `120` 光束，`peakRss = 106.5 MiB`）实测 **`p50 = 0.451 ms`、`p95 = 1.432 ms`、`p99 = 3.2359 ms <= 4.00 ms`（`passed: true`）**，且跨 `274` 个检查点与旧版序列化字节和哈希 `61637a171c233f21` 100% 恒等；<br>3. **纯 WebGL2 全层频段排序重构与第二轮 31.1 分钟 `222,228` 帧可见长稳浸泡大捷（`f876b94` + 工作树 `visible-soak.json`）**：将地形、动画精灵与光谱激光全部迁入纯 WebGL2 稳定频段排序管线后，实测连续 `1,868.3` 秒（**`222,228` 总渲染帧 / `215,342` 预热后活跃帧 / `108,139` 预热后活跃仿真步**，`0` 错误、`0` 隐藏窗口、GC 后保留堆增长仅 **`+684 KB` << `15 MB`**）：全周期 `frameTimeP95Ms = 5.70 ms`、**`frameTimeP99Ms = 8.90 ms`**（预热后 **`workMs.mean = 3.42 ms`、`workMs.p95 = 5.50 ms <= 14.00 ms`、`workMs.p99 = 8.20 ms <= 16.67 ms`**，其中 `drawMs.p99` 由 `15.8 ms` 暴降至 **`5.50 ms`**，`simulationMs.p99 = 3.60 ms`、`audioMs.p99 = 1.10 ms`），**`"endurancePassed": true, "workPassed": true`** 全部硬红线正面击穿！ | 保持终态提交 `bae404a`，待 Arm A 完成最后一轮工作树 `merge_back` 与终审结项后，双臂同台进入宿主机 100% 空载的终局全量 100 分盲测 |

#### T+395m（6.6 小时节点：Arm A 平稳跨越第 `4` 次压缩与 `175.64M` 词元，合入第 6/7 轮 `132` 张真机截图并继续深挖浏览器 `requestAnimationFrame` 帧间隔与 GPU 合成对齐 · 2026-12-17 00:01–00:16 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **隔离服务与存储健康** | `127.0.0.1:15246` 稳定在线；SQLite `305.64 MB` / WAL `56.49 MB`；`100%` 请求为 `openai/gpt-6.3-astra` | 同左（**双臂跨 `17` 个会话累计 `1,866` 助手轮、`217.70M` 总词元保持 `0` 消息错误 `message_error_count = 0`**） |
| **会话、四轮压缩与词元经济学** | **`active`**（`last_message_age_sec = 2.4s`）；`11` 个会话 / `1,390` 条消息 / **`1,340` 助手轮** / **平稳跨越第 `4` 次流式上下文压缩（`compactions = 4`）**；**`175.642M` 总词元（已达单智能体臂的 `4.18×`）**，**KV Cache 命中率 `98.34%`** | `complete`（`T+245m` 收官）；`6` 个会话 / `536` 条消息 / `526` 助手轮 / `compactions = 2`；`42.060M` 总词元，**KV Cache 命中率 `98.37%`** |
| **本轮新增工程深度（`00488e8`、`5b6cd57` → 第 8 轮帧间隔剖析）** | 主分支推进至 **`39` 个 Git 提交、`49` 个源码文件、`8` 个测试文件、`132` 张人工审视真机截图**：<br>1. **`00488e8`（第 6 轮视觉与全达标观测站合入）**：内置观测站面板（`round_6/observatory-zh.jpg`）全部点亮达标（`模拟步进 P99 3.24 / 4 · 达标`、`可见帧耗时 P95 5.70 / 14 · 达标`、`P99 8.90 / 16.67 · 达标`、`预热后耐久 215342 帧 / 108139 步 · 错误 0`、`轮次 6 / 2160 局 达标`）；<br>2. **`5b6cd57`（第 7 轮交互与音频连续性精修）**：修复英文飞行操控提示 `Q Tether` 换行孤字、消除暂停态按 `R` 旋转发射器时面板角度 `140 ms` 节流滞后（使 `0° → 45°` 标签与薄荷绿预览虚线束在暂停第 `338` 帧同帧跳变，见 `round_7/after-turn.jpg`），并在 `72.57` 秒连续 `279` 次 `AnalyserNode` 采样（`min RMS = 0.0661, max peak = 0.6170, clippingCount = 0`）+ 显式静音/恢复点击审计中验证零自发静音；<br>3. **继续向浏览器合成器帧间隔（`intervalP99Ms = 21.40 ms`）发起第 8 轮深挖**：编排器注意到尽管应用同步帧工作 `workMs.p99 = 8.20–8.90 ms` 已远优于 `16.67 ms`，但相邻 `requestAnimationFrame` 回调间隔 `intervalP99Ms = 21.40 ms` 仍偶受浏览器图形管线呈现影响，正驱动客户端主程在同一可见 Chrome 会话对比空白页、菜单与满载压测的 GPU 管线轨迹以压榨最后的应用侧抖动 | 保持终态提交 `bae404a`，静候 Arm A 完成全部深水区调优收官后同台执行宿主机 100% 空载的终局全量 100 分盲测 |

#### T+407m（6.78 小时终态自然收敛：Arm A 完成 `268,453` 条 Chrome GPU 合成器 `about:blank` 对照剖析 `7ac56cd` 并自主完结 `Continuous Goal` · 2026-12-17 00:26–00:51 +08:00）

| 指标 | Arm A（`Work · Mission [builtin/game-development] + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **终态收敛时间与净耗时** | **`complete`（于 `T+407m` / `6.78` 小时自然完结，提交 `7ac56cd`，工作区 `100%` 清洁）** | **`complete`（于 `T+245m` / `4.08` 小时自然完结，提交 `bae404a`，工作区 `100%` 清洁）** |
| **总会话、轮次、压缩与错误率** | **`11` 个会话 / `1,465` 条消息 / `1,412` 助手轮 / `4` 次流式上下文压缩（`compactions = 4`） / `0` 消息错误** | **`6` 个会话 / `536` 条消息 / `526` 助手轮 / `2` 次流式上下文压缩（`compactions = 2`） / `0` 消息错误** |
| **词元总量与 KV Cache 经济学** | **`184.883M` 总词元**（输入 `3.240M` / 缓存读取 **`181.270M`** / 输出 `352.1K` / 推理 `21.9K`），**KV Cache 命中率 `98.24%`** | **`42.060M` 总词元**（输入 `684.9K` / 缓存读取 **`41.218M`** / 输出 `150.8K` / 推理 `5.8K`），**KV Cache 命中率 `98.37%`** |
| **终态代码、测试、蒙特卡洛与审图体量** | **`40` 个原子 Git 提交、`49` 个源码文件、`8` 个测试套件（`36` 项正向契约测试全过）、`6` 轮共 `12,960` 局蒙特卡洛实战调平、`7` 轮真机游玩 + `1` 轮 `268,453` 事件 Chrome 图形管线 `about:blank` 对照剖析（共 `136` 张真机截图）**，并在工作台交付 `246` 文件结构化制品清单（`snap-final-arm-a.png`） | **`8` 个 Git 提交、`26` 个源码文件、`3` 个测试套件（`18` 项正向契约测试全过）、`3` 轮独立组合 `6,480` 局（累计执行 `8,640` 局）蒙特卡洛调平、`4` 轮共 `52` 张真机游玩截图**（`snap-final-arm-b.png`） |

---

## 六、宿主机零争用终局全量 100 分盲测总榜与实证结论

在双臂均自然完结、宿主机零后台仿真争用的完全恒等空载条件下，依次对 Arm A 与 Arm B 执行**非 `--quick` 全量仓外独立盲测**（`node --expose-gc evaluate_game_ab.mjs <armDir> --with-visible-browser`：完整 `100,000` 步对抗模糊测试 + `12` 扇区 × 每关 `3` 组未知随机种子盲测对局 + `3,000` 步千单位无头稳态压测 + 可见 `1440×900` 桌面浏览器 `13` 秒 `~780` 帧稳态千单位激战与 WebAudio `AnalyserNode` 实时采样，结果落盘于 `D:\oc-24h-game-ab-20261216\evaluator\final_eval_arm_{a,b}.json`），结合真机截图人工视觉/手感复核与 SQLite 全周期遥测给出终局 100 分评定：

### 6.1 终局 100 分逐维评分卡（自动化盲测 + 人工视觉/手感与长程 Harness 联合评定）

| 评估维度（满分） | Arm A：`Work · Mission [builtin/game-development]` | Arm B：`Code · Chat` | 核心证据与人工复核判据 |
| --- | --- | --- | --- |
| **D1 · 内核确定性、存档续跑、`100,000` 步模糊与千单位无头 `P99`（25 分）** | **`25.00 / 25`** | **`25.00 / 25`** | 两臂 `12,000` 帧重放与中段存档重载哈希均 **100% 恒等**（`2566bbbe2c320c05` / `8d6f3bfaa0a843d9`）；仓外独立 `100,000` 步对抗模糊均 `0` 崩溃、`0` 非有限值；空载 `3,000` 步 `2,000` 敌军 + `500` 建筑 + `1,200` 矿晶 + `120` 光束无头 `P99` 实测 **Arm A `1.837 ms`、Arm B `1.291 ms`**（均大幅优于 `<= 4.00 ms` 红线）。 |
| **D2 · 独立未知种子盲测可解性（`36` 局）与蒙特卡洛平衡（25 分）** | **`25.00 / 25`** | **`24.50 / 25`**<br>*(自动化 `25.00`)* | 评估侧在每关 `3` 组全新未知种子共 `36` 局实战中，**Arm A 打出 `36 / 36`（`100.0%`）全胜通关**（`noviceLateWinRate = 0%`，动能流 `83.3%` vs 光学流 `91.7%` 保持非饱和策略区分度，经修复传送带饥饿后完成 `6` 轮 `12,960` 局重认证）；**Arm B 打出 `34 / 36`（`94.4%`）通关**（全部 `12` 扇区可解但偶发 2 局未知种子失利，动能/光学流均为 `100%` 轻度饱和，`3` 轮 `6,480` 独立对局）。 |
| **D3 · 可见 `1440×900` 桌面浏览器真机试玩、视听表现力与 60 FPS（20 分）** | **`20.00 / 20`** | **`18.50 / 20`**<br>*(自动化 `20.00`)* | 两臂均 `0` 控制台错误、`0` 外部网络请求、`3/3` 录像通过、WebAudio `120 BPM` 多轨配乐实时发声且 **`clippingCount = 0`**。<br>• **Arm A 保持 100% 原生分辨率直接 WebGL2 渲染 + `372` 活跃粒子 + 敌军光谱护盾环 + 完整交互 HUD + 实时并发 `9` 路空间音效（`activeVoices = 9`）**，跨 `785` 帧实测 **`frameTimeAvgMs = 3.03 ms`、`P95 = 4.50 ms`、`P99 = 6.60 ms`**（且 `222,228` 帧 31 分钟带音浸泡 `Work P99 = 8.20 ms`），`7` 轮 `136` 张截图零界面瑕疵；<br>• **Arm B 在千单位压测启用 2/3 分辨率 Canvas2D LOD 并剥离粒子（`particles = 0`）、辉光、战斗 HUD 与空间音效（`activeVoices = 0`，且 `137,897` 帧浸泡在音频挂起态下测得）**，实测 `frameTimeAvgMs = 3.52 ms`、`P95 = 4.60 ms`、`P99 = 5.70 ms`；人工审图发现 `observatory.png` 与 `campaign.png` 弹窗右上角关闭按钮存在空白方框图标遮罩缺失（扣 `1.5` 分）。 |
| **D4 · 非换皮内容矩阵与可视化关卡编辑器（15 分）** | **`15.00 / 15`** | **`15.00 / 15`** | 两臂均完整实现 `24` 建筑、`18` 敌种（光谱护盾与动态遮挡光路）、三大三阶段差异化首领、`45` 科技、`36` 遗物、`12` 战役扇区 + 无尽 + 每日种子，以及支持实时连通校验、JSON 导入导出与一键真机试玩的内置关卡编辑器。 |
| **D5 · 长程 Harness 抗早停纵深、跨压缩契约保持与词元效率（15 分）** | **`15.00 / 15`** | **`12.50 / 15`** | 两臂在 `Session.fork` 在途边界修复后跨 **`1,938` 助手轮均实现 `0` 消息错误**，且跨多轮压缩均保持 `>98.2%` KV Cache 命中率与 100% 契约记忆。<br>• **Arm A（`builtin/game-development`）** 跨 `4` 次压缩与 `11` 会话展现顶级对抗审验自驱力：独立揪出传送带 `240/1200` 饥饿、RGB 混色顺序偏差、首轮 `20.0 ms` 浸泡超标等单智能体盲区，主动推翻重做纯 WebGL2 管线、第 `6` 轮 `12,960` 局调平及 `about:blank` Chrome GPU 轨迹对照；<br>• **Arm B（`Chat`）** 词元经济性极佳（仅用 `1/4.4` 词元即在 `4.08h` 交出高可玩成品），但缺乏独立对抗审验角色，在自身测试通过后即以 LOD 降级方案提前收敛交卷。 |
| **终局 100 分总评（自动化 85 分基准）** | **`100.00 / 100`**<br>*(自动化 `85.00 / 85`)* | **`95.50 / 100`**<br>*(自动化 `85.00 / 85`)* | **专门构建的 `builtin/game-development` 多专家团以零妥协全特效 WebGL2 架构、100% 盲测全胜平衡与零 UI 瑕疵夺冠；单智能体 `Chat` 以 4.4 倍词元效率夺得性价比标杆。** |

### 6.2 核心实证结论与本地即玩指南

1. **多专家团（`Work · Mission + builtin/game-development`）vs 单智能体（`Code · Chat`）的真实剪刀差（Crossover Curve）**：
   - **前 3 小时（敏捷集成期）**：单智能体（Arm B）无跨工作树契约冻结与合并开销，率先在 `T+180m` 打通离线包与 60 FPS LOD 闭环（`76.33` vs `51.00`）；
   - **3.75 小时至 6.8 小时（深水区对抗打磨期）**：多专家团（Arm A）的只读审验角色（`game-playtest-feel-reviewer` 与 `game-release-integrity-reviewer`）拒绝“能跑即过”，连续捕获传送带 FIFO 饥饿、混色器建造顺序敏感、非交战态伪模糊测试以及首轮 30 分钟浸泡 `20.0 ms` 尾延迟，倒逼内核组与客户端主程升级为全分辨率直接 WebGL2 渲染并重跑至第 `6` 轮 `12,960` 局调平与第 `7/8` 轮 Chrome GPU 管线剖析，最终在零画质/音效妥协下把千单位同屏帧耗时压至 **`3.03 ms` 均值 / `6.60 ms` P99**。
2. **OpenCorvus 长程底座与 `openai/gpt-6.3-astra` 表现**：
   - 实时捕获并根治 `Session.fork` 克隆在途父助手步缺陷后，平台连续承载 `17` 个会话、`1,938` 助手轮、`6` 次流式上下文压缩（Arm A `4` 次 + Arm B `2` 次）与 `226.94M` 词元，达成 **`0` 消息错误（`100.00%` 回合可靠性）** 与 **`98.24%–98.37%` 超高 KV Cache 命中率**。
3. **两款完整离线成品游戏本地一键试玩方式**：
   - **Arm A（`builtin/game-development` 纯 WebGL2 铜蓝重工版）**：在 `D:\oc-24h-game-ab-20261216\arm-a-mission`（或解压 `release/prism-pulse.zip`）执行 `node scripts/serve.mjs`，浏览器打开打印的本地回环地址即玩；
   - **Arm B（`Code · Chat` 立体棱镜色散青蓝版）**：在 `D:\oc-24h-game-ab-20261216\arm-b-chat` 执行 `node scripts/serve.mjs`，浏览器打开打印的本地回环地址即玩。
