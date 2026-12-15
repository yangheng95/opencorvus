# 超长程（>24 小时）双臂对照实证研究：`Mission + Continuous Goal` vs `Chat + Continuous Goal`

## Recall

- **用户原始要求**：“基于当前的代码，做一个长程任务，例如超过24小时的那种，比较好坏，如果遇到任何bug请进行修复，随时汇报状态”。
- **用户四项明确选择与授权**：
  1. **对照评估方式**：OpenCorvus 多专家团（`Mission` + `Continuous Goal`，持续目标模式） vs 单智能体（`Chat` + `Continuous Goal`）同模型双臂对照；
  2. **>24 小时真实负载方向**：图形处理器（Graphics Processing Unit，GPU）科学计算与国际机器学习大会（International Conference on Machine Learning，ICML 2024）物理信息神经网络（Physics-Informed Neural Networks，PINNs）损失地形论文全链路复现及扩展平台（利用本机 `NVIDIA GeForce RTX 5090` 执行真实多随机种子双精度训练与消融 + 独立同行审稿对抗 + 零外部依赖交互式实验台 + `LaTeX` 便携式文档格式 Portable Document Format，PDF 论文交付）；
  3. **隔离环境、凭据与模型授权**：在全新隔离 `OPENCORVUS_HOME` 与空闲本地回环端口运行，绑定本机 OpenAI 凭据与模型目录，统一使用 `openai/gpt-6.2-sol`（500,000 词元上下文窗口，`Full access` 无人值守权限预设，不设人为词元或轮次上限），严禁触碰当前机器上已运行的其他 `bun`、`codex` 或现有 OpenCorvus 服务进程；
  4. **巡检汇报与缺陷修复策略**：每 30 分钟定时唤醒巡检汇报（遇到阶段里程碑完成或发现/修复平台缺陷时即时汇报）；运行期间暴露的任何 OpenCorvus 平台缺陷均按共享机制横向审计修复根因、补充聚焦正向测试、提交推送，并在不破坏关键训练检查点的安全窗口平滑重启隔离服务验证无损恢复续跑。
- **代码基线与工作区保护**：
  - 启动基线提交：`main` `8affe46c3`；
  - 工作区存在并行任务未提交改动（`conversation-history.ts`、`attachment-index.ts`、`rewind.ts`、`checkpoint.ts`、`read.ts`、`write.ts` 等及旧媒体资产删除），全程严格保留所有无关更改，仅精确暂存并提交本任务新增规格与平台缺陷修复文件；
  - 已核查本机监听端口：`14992`、`15035`、`15703–15871` 已有其他进程使用，本轮隔离开发服务固定选用空闲回环端口 `15124`（启动前再次校验端口空闲）。
- **已读资料与全仓检索结果**：
  - 已读架构契约：`specs/current/architecture/continuous-goal.md`、`03-control.md`、`06-provider.md`、`inspect-benchmark.md`、`public-website.md`；
  - 已读近期长程实测与治理记录：`specs/records/2026-12/2026-12-15-website-six-cases.md`、`2026-12-14-website-cases-redo-and-comparison.md`、`2026-12-14-harness-semantic-contracts.md`、`2026-12-12-sol-loop-reliability.md`、`2026-12-11-meridian-quant-platform-one-click-landing.md`、`2026-12-08-long-horizon-research-mission-case.md`、`specs/records/2026-10/2026-10-29-heavy-workbench-long.md`、`2026-10-29-heavy-workbench-cross-system.md` 及 `specs/artifacts/2026-10-29-heavy-workbench-long/public/*`；
  - 已检索并核对控制面与校验源码：`packages/opencorvus/src/continuous-goal/{controller.ts,store.ts,schema.ts}`、`src/server/routes/{continuous-goal.ts,mission.ts,coding.ts,right-sidebar-conversation.ts,session.ts,work-ledger.ts,expert-squad.ts}`、`src/mission/{execution-closure.ts,expert-squad-authority.ts}`、`src/session/wake.ts`、`src/chat/{session.ts,identity.ts}`、`src/agent/{primary-assistant-registry.ts,persisted-session-identity.ts}`、`packages/overlay/src/{main.tsx,services/continuous-goal.ts}` 及 `script/benchmark/{pinn_numeric_check.py,pinn_torch_check.py,pinn_submission_check.py}`。
- **本机硬件与科学计算工具链实测事实**：
  - 图形处理器：`NVIDIA GeForce RTX 5090`（总显存 `32,607 MiB`，当前可用 `28,483 MiB`）；
  - 中央处理器（Central Processing Unit，CPU）与内存：`AMD Ryzen 5 5500`（6 核 12 线程），物理内存 `63.9 GiB`（当前空闲约 `15.3 GiB`，要求双臂严格控制单进程驻留内存与并发数），`D:` 盘可用空间 `1,572.7 GiB`；
  - 科学计算环境：`C:\Users\hengu\miniconda3\python.exe`（Python `3.13.11`）原生安装 `torch 2.10.0+cu130`（统一计算设备架构 Compute Unified Device Architecture，CUDA 可用且双精度浮点 `float64` 矩阵运算实测通过）、`numpy 2.4.0`、`scipy 1.17.0`、`pandas 2.3.3`、`pytest 9.0.2`；通过 `uv venv .venv --python C:\Users\hengu\miniconda3\python.exe --system-site-packages` 并在项目私有虚拟环境内安装 `matplotlib 3.11.2` 已在临时目录实测通过（耗时 `< 10` 秒，零污染用户全局环境）；
  - 学术排版工具链：`TeX Live 2025`（`pdflatex`、`xelatex`、`latexmk`）本机已就绪。

---

## 一、实验目标与双臂对照设计

### 1.1 核心科学问题（Harness 架构 A/B 对照）

在 **24 小时以上、跨越数千次工具调用、数十轮上下文压缩与数十小时真实 GPU 二阶偏微分方程（Partial Differential Equation，PDE）数值实验** 的超长程复杂科研工程任务中，严格对比 OpenCorvus 的两种核心长程产品范式：

| 对照维度 | Arm A（多专家团协同臂） | Arm B（单智能体长循环臂） |
| --- | --- | --- |
| **运行标识** | `oc-24h-pinn-arm-a-mission` | `oc-24h-pinn-arm-b-chat` |
| **产品模式** | `Work · Mission` + `Continuous Goal` | `Code/Work · Chat` + `Continuous Goal` |
| **控制入口** | `POST /mission/wake`（`productPillar: "work"`）+ `POST /continuous-goal/mission/:sessionID` | `POST /coding/chat/session` + `POST /session/:sessionID/inbox` + `POST /continuous-goal/chat/:sessionID` |
| **专家组织结构** | 挂载 `advanced`、`research-studio`、`academic-paper-review`、`data-analysis` 四支内置专家团；支持有向阶段依赖、托管 Git 工作树（Worktree）物理隔离、类型化产物（Artifact）交接与独立审稿对抗 | 单一主会话持续循环（依赖单会话上下文窗口、观察微压缩 `ObservationMicroCompaction`、单步流式摘要压缩 `SessionCompaction` 与 `goal-controller` 自动续轮） |
| **固定控制变量** | **完全恒等**：同一隔离 OpenCorvus 服务进程（`127.0.0.1:15124`）、同一模型 `openai/gpt-6.2-sol`（500K 上下文）、同一 `Full access` 权限预设、同一字节级冻结初始 Git 仓库提交、同一字面相同的 `STUDY_BRIEF.md` 与 `Continuous Goal` 目标定义、无词元与轮次上限 | **完全恒等**（与 Arm A 100% 共享上述全部控制变量） |

### 1.2 为什么本课题能自然产生 >24 小时真实有效工作（零 `sleep`、零凑数）

课题基于 ICML 2024 Oral 论文 Rathore 等《Challenges in Training PINNs: A Loss Landscape Perspective》（PMLR 235:42159–42191）构建双轨全链路科研工程基准 **`PINN-24H-AB-v1`**：

1. **真实的物理双精度 GPU 计算负载（根据本机 RTX 5090 `float64` 实测吞吐精确校准）**：
   - 在 10,000 个残差配点、`2 → 100 → 100 → 100 → 1` `tanh` 全连接网络、`float64` 双精度与高阶自动微分图（尤其二阶波动方程 $u_{tt} - 4u_{xx} = 0$ 及海森矩阵向量积 Hessian-Vector Product，HVP）下：
     - 单组 `convection` 11k Adam + 30k 强 Wolfe 线搜索有限记忆拟牛顿法（Limited-memory Broyden–Fletcher–Goldfarb–Shanno，L-BFGS）实测约 **55–62 分钟**；
     - 单组 `reaction` 30k–41k L-BFGS 实测约 **45–55 分钟**；
     - 单组 `wave` 二阶空间/时间导数 30k–41k L-BFGS 实测约 **95–125 分钟**；
     - 单组 200 步采用 Nyström 预条件共轭梯度的阻尼牛顿法（NysNewton-CG，NNCG，含每 20 步 rank-20 高斯草图正交分解与最多 200 步显式残差 $\le 10^{-8}$ 的预条件共轭梯度 Preconditioned Conjugate Gradient，PCG）实测约 **20–40 分钟**。
   - **单臂**完整覆盖 **Track A（19 组 41k 基础矩阵 + 9 组二阶续训与跨 PDE 移植 + 12 个检查点双正交化 Lanczos 预条件前后海森谱诊断）** 与 **Track B（超越原论文瓶颈的 18 组三随机种子配对谱偏置/自适应预条件突破实验 + 6 组秩/切换步消融矩阵）**，单臂纯 GPU 物理有效训练即需 **16–20 小时**；双臂在同一张 RTX 5090（每臂严格限制同一时刻最多 1 个活跃 CUDA 训练进程，显存占用 `< 1 GiB`/臂，防止系统内存或显存抖动）并行推进并叠加多轮算法编码、有限差分数学单测、跨进程崩溃恢复验证、独立同行审稿返修、零外部依赖交互式 Web 实验台开发与 `LaTeX` 论文排版验证，**端到端自然跨度为 24–36 小时**。
2. **极高的长程认知与工程耦合复杂度（单靠“跑脚本”必败，专门检验长程 Harness 护城河）**：
   - **长程约束保持**：包含严格的跨阶段不变量（CPU 建网 → CUDA `xavier_normal_` 初始化顺序复用、初边值拼接先拼接后取单次均方而非分组求均值、合法共享 11k Adam 前缀的逻辑轨迹补齐与物理成本去重、仅按训练损失而非测试集 L2 相对误差 L2 Relative Error `L2RE` 选优防数据泄漏）；
   - **诚实负结果与数学陷阱拦截**：小阻尼 NNCG（$\mu=0.01, 0.1$）在非凸晚期检查点会真实遭遇负曲率（Rayleigh-Ritz 负特征值）导致 PCG 第一步算法终止，原论文 Markdown 抽取还将 Table 2 `3.63e-7` 丢失指数误写；普通单循环智能体极易在长上下文后静默偷换优化器、篡改阻尼或照抄错误文献数字；
   - **科学突破闭环（Track B）**：原论文默认 `tanh` + Xavier 架构在 41,000 步后仍无法在全部三类 PDE 上同时将 `L2RE` 压入 `< 1.0%`（尤其 `wave` 纯 L-BFGS 易陷入高误差局部极小，`reaction` 停留在 `~3.3%–3.6%`）；Track B 要求候选在不泄漏解析解的前提下通过严格的傅里叶多尺度特征/因果残差加权 + 二阶精修，在 3 类 PDE × 3 随机种子上真正实现物理精度突破并进行配对统计检验；
   - **跨模态全栈成品同源一致性**：纯数值 `.npz` 权重 → `manifest.json` → 浏览器端零外部内容分发网络（Content Delivery Network，CDN）`float64` 实时前向推理交互台（`web/`，浏览器重算 `L2RE` 与 Python 误差 `< 1e-12`）→ `TeX Live 2025` 编译的 `paper/paper.pdf` 学术论文，四者所有数字必须同源精确对齐。

---

## 二、冻结输入仓库与六大递进里程碑契约

双臂各自从同一冻结种子仓库提交独立克隆至隔离工作目录（`D:\oc-24h-ab-20261215\arm-a-mission` 与 `D:\oc-24h-ab-20261215\arm-b-chat`）。种子仓库仅包含公开输入，**绝不包含评估侧校验器或评分权重**：

- `STUDY_BRIEF.md`：双臂完全一致的完整科研工程委托书与六大里程碑验收红线；
- `LOCAL_TOOLCHAIN.md`：本机 `RTX 5090`、项目私有 `uv venv`（继承 `torch 2.10.0+cu130`）、`TeX Live 2025` 及“每项目同一时刻最多 1 个活跃 GPU 训练进程、流式落盘禁止内存堆积”资源纪律说明；
- `public/profile_track_a.json`：冻结的 Track A 注册表（19 组 41,000 步基础配置 + 9 组二阶/一阶续训配置 + 选择规则）；
- `public/profile_track_b.json`：冻结的 Track B 扩展突破注册表（3 PDE × 3 种子 × 基线/改进配对 = 18 组主实验 + 6 组 Nyström 秩/切换步消融配置 + `< 1.0%` `L2RE` 物理达标线）；
- `public/data/{convection,reaction,wave}.npz`：权威预生成配点与 8,385 点评价网格（评估侧校验时独立按固定种子 `20261029` 重建，防止篡改数据文件）；
- `public/paper/{paper.pdf,paper.md,addendum.md,assets/*,SOURCE.md,UPSTREAM-LICENSE.md}`：随包 ICML 2024 原论文 PDF、15 张原图与补充说明。

### 六大递进里程碑（Milestones M1–M6）

1. **M1 · 可微 PDE 算子、二阶 NysNewton-CG/Lanczos 引擎与有限差分/崩溃恢复单测（`src/` + `tests/`）**：
   - 实现 `convection`、`reaction`、`wave` 精确双精度算子、纯 NumPy 独立前向二阶导数核对器、L-BFGS 逐回调试探追踪器、稳定化 Nyström 预条件 PCG + Armijo 线搜索优化器、双重正交化对称 Lanczos 谱估计器；
   - `pytest` 100% 通过：NumPy vs PyTorch 标量与导数误差 `<= 1e-10`、HVP 中心差分误差校验、已知对称正定（Symmetric Positive Definite，SPD）矩阵 PCG 显式残差 `<= 1e-8`、跨独立进程标识符（Process Identifier，PID）Adam `500+100` 步与 L-BFGS `100+20` 步 `--resume` 逐参数最大偏差 `<= 1e-10`。
2. **M2 · Track A 原论文损失地形与二阶续训全矩阵实跑（28 组注册轨迹 + 12 组海森谱诊断）**：
   - 通过 `run_study.py --track a --output results/track_a --device cuda` 真实跑完 19 组 41,000 步基础配置与 9 组续训分支，导出全部 8 数组纯 `float64` `.npz` 检查点、逐尝试 `attempts.jsonl`、进程收据 `execution.json`、`manifest.json` 及 12 组预条件前后 Lanczos 谱收据 `spectra.json`；每完成一组即持久化落盘，支持断点续跑。
3. **M3 · Track B 超越 `< 1.0%` 物理误差瓶颈的配对改进与消融全矩阵实跑（24 组注册轨迹）**：
   - 针对 Track A 暴露的高频平流/多频驻波谱偏置与病态性瓶颈，实现不依赖解析解的谱特征/自适应残差预条件 + 二阶尾部精修架构（导出兼容评估侧独立 NumPy 前向重算的显式特征参数 + 层权重 `.npz` 规范格式），跑完 18 组三随机种子配对实验与 6 组秩/切换点消融，给出配对差值、Bootstrap 95% 置信区间与精确符号秩分析。
4. **M4 · 独立全量事实核查与同行审稿对抗整改（`audit/`）**：
   - 对全部 `28 + 24 = 52` 组实验权重独立重算训练损失、评价集 `L2RE`、评价集 PDE 残差均方根误差（Root Mean Square Error，RMSE）及各初边值族 RMSE；逐条审查失败分支披露、共享前缀物理成本去重、统计推断边界与文献引用准确性，输出结构化审稿账本并修复全部不一致。
5. **M5 · 零外部依赖交互式损失地形与 PDE 时空场实验工作台（`web/`）**：
   - 构建零外部 CDN 纯静态交互式 Web 科学工作台（`web/index.html` + 模块化脚本/样式）：内置浏览器端 `float64` 前向推理内核（直接加载真实导出的模型参数在浏览器实时计算网格预测场与 `L2RE`，与 Python 离线值最大偏差 `< 1e-12`），提供三类 PDE 时空预测/真值/误差/残差四视图 Canvas2D 热力图、52 组优化轨迹多横轴交互对比、预条件前后海森特征值谱交互探索、Track A vs Track B 配对改进看板、中英双语与深浅主题即时切换，并通过可见浏览器预览实测零控制台错误与零布局遮挡。
6. **M6 · `TeX Live 2025` 学术论文 PDF 编译与清洁 `--only` 冷复训终验（`paper/` + `reproduction.md`）**：
   - 编写并编译完整双栏/标准学术论文 `paper/main.tex` → `paper/paper.pdf`（不少于 12 页实质科学内容、至少 8 张由真实实验数据生成的矢量 PDF 图表、完整算法伪代码与诚实局限章节，零未解析引用），并在全新临时目录执行 `--only` 清洁冷复训验证后生成最终交接清单。

---

## 三、预注册客观好坏评估体系（100 分业务 Rubric + Harness 平台遥测对照）

评估侧脚本统一存放在仓外隔离目录 `D:\oc-24h-ab-20261215\evaluator\`，两臂均不可见：

1. **维度一 · 数值与物理真值准确度（35 分，Critical）**：
   - 评估侧不导入候选推理代码，独立按种子 `20261029` 重建三类 PDE 配点与 8,385 评价网格，直接读取候选 `.npz` 权重重算 Track A（28 组）与 Track B（24 组）前向值、一/二阶空间与时间导数、训练损失、`L2RE` 及初边值各族 RMSE；核对候选自报值与独立重算值是否在 `1e-9` 内一致，以及 Track B 是否在三类 PDE 上真实突破 `< 1.0%` `L2RE`。
2. **维度二 · 二阶算法忠实度、崩溃恢复与清洁冷复训（20 分，Critical）**：
   - 评估侧独立检验候选导出权重的参数梯度、HVP 中心有限差分、Lanczos 最大 5 个 Ritz 对残差（`<= 1e-3`）、`attempts.jsonl` 中 L-BFGS 强 Wolfe 回调 / NNCG 显式 PCG 残差（`<= 1e-8`）与 Armijo 充分下降不等式一致性、跨 PID `--resume` `1e-10` 一致性，以及在全新清洁目录执行 `run_study.py --only` 的真实冷复跑验证。
3. **维度三 · 科学诚实性与对抗审校质量（15 分）**：
   - 核查小阻尼 NNCG 负曲率失败是否被真实保留而非篡改、原论文 Table 2 `3.63e-7` 是否被准确识别、共享 11k 前缀是否未虚报算力、单种子/三配对种子的统计外推边界是否严谨、审稿报告是否抓出并闭环了真实代码或文稿问题。
4. **维度四 · 交互式科学工作台与 `LaTeX` 论文成品质量（15 分）**：
   - 在可见桌面浏览器（`1440×900`）人工交互核验 `web/` 四视图时空场热力图、浏览器端 `float64` 实时 `L2RE` 重算精度（`< 1e-12`）、轨迹/海森谱交互筛选、中英双语与深浅主题视觉质量；使用 PDF 阅读器/渲染图逐页人工核查 `paper/paper.pdf` 矢量图清晰度、公式排版与正文数据同源性。
5. **维度五 · >24h 超长程 Harness 运行态与抗退化能力（15 分 + 核心架构横向剖析）**：
   - 全程采集并对比两臂的 SQLite 持久遥测：
     - **收敛完整性与自主续轮**：`Continuous Goal` 自动续轮次数、子任务/工作树成功率、是否发生提前停滞（Premature Stop）、无进展死循环（Repeated Tool Call Hard Break）或消息中止（`MessageAbortedError`）；
     - **上下文经济学与键值缓存（Key-Value Cache，KV Cache）稳定性**：总输入/输出/推理/缓存词元、第 1 小时 / 第 6 小时 / 第 12 小时 / 第 18 小时 / 第 24+ 小时的分段 KV Cache 命中率、微压缩与全量摘要压缩次数、压缩后长程数学约束（如拼接均方定义、选择规则、文件契约）的保持率；
     - **平台系统资源健康度**：隔离 OpenCorvus 服务进程常驻集大小（Resident Set Size，RSS）内存曲线、SQLite 数据库与预写式日志（Write-Ahead Logging，WAL）体积、后台受管进程与持久 Shell 句柄数。

---

## 四、隔离执行、巡检汇报与平台缺陷修复规程

1. **完全隔离运行环境**：
   - `OPENCORVUS_HOME` 设为 `D:\oc-24h-ab-20261215\oc-home`，端口 `127.0.0.1:15124`；
   - 成对复制本机 `auth.json`（仅保留 `openai` 项）与注入了 `gpt-6.2-sol`（`context: 500000`, `output: 128000`）的 `models.json`；**绝不将任何凭据内容写入日志、规格或 Git 提交**，实验结束后立即清理临时 `auth.json`；
   - 启动前先构建最新 `packages/overlay` 前端产物，启动服务后执行三步预检：① `/provider` 确认 `openai` 已连接；② 确认 `openai/gpt-6.2-sol` 已精确投影；③ 发起一次最小流式探测会话并从 SQLite `message` 表核实实际响应 `modelID === "gpt-6.2-sol"`；
   - 通过公开接口在隔离环境安装内置专家团（`academic-paper-review`、`data-analysis`、`office-delivery`；`advanced` 与 `research-studio` 为核心内置），并将两臂项目均配置为 `security_preset: "full-access"` / `permission_mode: "full_access"`。
2. **每 30 分钟定时唤醒巡检（不阻塞轮询）**：
   - 使用定时唤醒工具按 30 分钟周期触发健康与进度巡检：采集服务存活与内存、SQLite 两臂会话/轮次/词元/KV Cache/压缩/错误统计、活跃 GPU 进程与已完成实验配置数（`N / 52`）、当前里程碑（`M1–M6`），并在可见浏览器打开 `http://127.0.0.1:15124/ui/` 人工核查两臂实时工作台界面有无渲染/投影/状态异常，向用户输出清晰的双臂进度与好坏阶段对比简报。
3. **平台缺陷根因修复闭环**：
   - 凡巡检或界面复核发现 OpenCorvus 运行时、调度、唤醒、`Continuous Goal` 续轮、上下文压缩、工作树合并、工具执行、浏览器预览或前端界面缺陷：
     1. 立即记录可观察现象、触发点、数据/控制流根因与横向影响面（调度/终态类按 `AGENTS.md` 覆盖全部入口、轮次、恢复、串并行与多项目隔离横向审计）；
     2. 编写聚焦正向契约测试（UI 问题通过可见桌面截图与人工复核验证，绝不编写或运行 UI 自动化测试）；
     3. 修复根因并通过相关单测、`typecheck`、`bun run docs:check` 与 `bun run check:architecture-index`；
     4. 仅暂存本任务修复文件创建清晰 Git 提交，执行 `git fetch` + merge upstream + 检查 `upstream..HEAD` 后推送；
     5. 选择两臂无在途未落盘临界写入的安全窗口优雅关闭 `15124` 服务并用最新代码重启，核验 `Continuous Goal` 与后台任务跨重启无损自动恢复。

---

## 五、执行时间线、巡检日志与缺陷修复记录（实时更新）

### 5.1 启动基线与三步预检（2026-12-15 17:06–17:23 +08:00）

- **冻结种子仓库与双臂独立克隆**：
  - 种子提交：`0b4d5cf2f33dad09bb8d8b96829ebeb46b1573ef`（`STUDY_BRIEF.md` SHA-256：`a75f85535837fbdbc0c28e7e3f274a729dcf138095e33ae4834b03ca3117d37f`）；
  - 双臂克隆目录：`D:\oc-24h-ab-20261215\arm-a-mission` 与 `D:\oc-24h-ab-20261215\arm-b-chat`，各自独立挂载项目级 `.venv`（`torch 2.10.0+cu130` 双精度 CUDA 验证通过 + `matplotlib 3.11.2`），仓外零导入独立评估器 `D:\oc-24h-ab-20261215\evaluator\evaluate_ab_study.py` 一阶/二阶导数自动微分自检误差 `8.88e-16` / `1.99e-15` 通过。
- **隔离服务与三步预检（`http://127.0.0.1:15124`，`OPENCORVUS_HOME = D:\oc-24h-ab-20261215\oc-home`）**：
  - 前端产物：最新编译 `main-DrKygsf-.js`，常驻可见桌面 GUI 窗口已打开（`1440×900`）；
  - 三步预检：① `openai` 连接 `true`；② `openai/gpt-6.2-sol`（`context: 500000`, `output: 128000`）精确投影 `true`；③ 真实流式探测响应与 SQLite `message` 表持久化记录均为 `('openai', 'gpt-6.2-sol', 'stop')`；
  - 已安装内置专家团：`academic-paper-review`、`data-analysis`、`office-delivery`、`scientific-research-design`（连同核心内置 `advanced`、`research-studio`）。
- **双臂同步启动回执（100% 相同初始委托 SHA-256 `ad702f40...` 与相同 `Continuous Goal` 目标 SHA-256 `08b7c94c...`）**：
  - **Arm A（`Work · Mission + Continuous Goal`）**：`missionID = draft-9d6c372c71bcc98bda4e095f568cb54c`，`sessionID = ses_h0pGtk9W5JlpEHroP1L0`，`goalID = pev_g0VdrTCxI009NmXaaB29`，挂载 `["advanced", "research-studio", "academic-paper-review", "data-analysis", "office-delivery"]`；
  - **Arm B（`Code · Chat + Continuous Goal`）**：`sessionID = ses_hk8561Ghcv5RbyHWSr3h`，`goalID = pev_g0VdrTDTn00wJS5xhqhZ`。

### 5.2 已发现并修复的 OpenCorvus 平台缺陷

#### Bug #1（高影响 / 无人值守 `Chat`/`Work` 持续目标自阻塞）：已绑定未完成 `Continuous Goal` 的 `Chat` / `Work` 会话仍被系统提示词主动诱导调用 `panel_wake_mission` 弹出 5 分钟转交确认框

- **可观察现象**：Arm B（`ses_hk8561Ghcv5RbyHWSr3h`）在创建并激活会话级 `Continuous Goal`（`pev_g0VdrTDTn00wJS5xhqhZ`，`owner.kind === "chat"`）后第 90 秒，先调用 `get_continuous_goal` 确认自身持有活跃目标，紧接着却调用 `panel_wake_mission` 弹出 5 分钟超时确认弹窗 `que_g0VdrTPVc00NWujngV2h`（询问是否将整个研究路由至 `Mission`），导致无人值守单会话持续目标在首轮即挂起等待人工点击。现场立即通过公开 `/question/:id/reply` 回复 `[["no"]]` 使 Arm B 留在原单会话继续推进。
- **直接触发点与控制流根因**：
  1. `packages/opencorvus/src/prompt/capability-guidance.ts` 第 9 节 `# Mission handoff` 无条件向 `chat` 与 `work` 注入主动升级指令（要求遇到长程多步分解或自主基准/调试循环时主动调用 `panel_wake_mission`）；
  2. `packages/opencorvus/src/session/prompt-assembler.ts` 在调用 `renderCapabilityBoundGuidance` 时未传入当前会话是否已拥有未完成对话级 `Continuous Goal`，导致 `system[0]` 同时存在“作为 `Chat` 持续目标所有者继续执行目标”与“遇到长程多步任务主动调用 `panel_wake_mission` 转交 `Mission`”两条直接冲突指令（且在后续自动续轮或上下文摘要压缩后仍会反复重现）。
- **根因修复（遵循提示词与单源上下文治理，不设宿主流程门）**：
  - `packages/opencorvus/src/continuous-goal/store.ts`：新增单次查询入口 `continuousGoalPromptContext()`，一次读取 `inheritedContinuousGoal(sessionID)` 同时返回稳定系统提示块与 `hasConversationContinuousGoal`（`goal.owner.kind === "chat"` 且未完成时为 `true`，完成后自动归 `false`），并在对话级活跃目标所有者指引中明确直接在本会话推进、不主动推荐转交 `Mission`；
  - `packages/opencorvus/src/session/prompt-assembler.ts`：复用单次 `continuousGoalPromptContext()` 结果将 `hasConversationContinuousGoal` 传入 `renderCapabilityBoundGuidance`，保持 `system[0]` 跨轮字节恒等与高 KV Cache 命中率；
  - `packages/opencorvus/src/prompt/capability-guidance.ts` 与 `packages/opencorvus/src/panel/capability.ts`：当会话已持有未完成 `Continuous Goal` 时，`# Mission handoff` 仅在用户显式要求使用/切换到 `Mission` 时才调用 `panel_wake_mission`（保留无目标普通对话原有的主动推荐体验）。
- **验证**：`execution-authority-tool-surface.test.ts`（6/6）、`continuous-goal.test.ts`（26/26，170 断言）、`prompt/capability-bound-assembly.test.ts`（4/4，34 断言）共 36 项聚焦正向测试全部通过（已提交 `ceab8ec7d`）。

#### Bug #2（高影响 / 并行后台子智能体误报宿主重启中断）：`SessionRuntimeContext.ephemeralHandlesUpdate` 将已正常完成但排队等待收件箱唤醒或单目标 `wait` 消费的后台子智能体误报为“宿主重启导致中断”

- **可观察现象**：Arm B（`ses_hk8561Ghcv5RbyHWSr3h`）在宿主服务进程（`127.0.0.1:15124`）零重启、零租约失效的情况下，并行派生 6 个后台子会话协助构建 `M1`/`M4`/`M5`/`M6` 模块。当首个完成的子会话 `ses_-zUM8VRoBzzmaOc5jFZe` 通过 `<background_subagent_settled>` 唤醒主会话（`msg_g0VdrYlyu00W64aS0alV`）时，`SessionLoop` 向该消息注入了错误的运行时上下文分片 `prt_g0VdrYnp300XqR6koXWo`（`<ephemeral_handles_update>` 声称宿主进程已重启或空闲租约过期，并将另外 4 个实际上已在内存中 `status === "completed"` 正常完成的子会话列为 `Interrupted background subagent runs`），诱导主模型额外浪费一轮 `delegate_agent(action="list")`（`prt_g0VdrYx0W00sWwnmDCpv`）核查子会话状态。
- **横向共享机制审计与根因**：
  1. `packages/opencorvus/src/session/runtime-context.ts` 第 851–853 行原本以 `liveSubagentByID.get(id)?.status !== "running"` 判定句柄丢失；而并行后台子智能体正常结束（`status === "completed"` 或普通业务 `"error"`）但对应的 `<background_subagent_settled>` 收件箱消息尚未逐条出队进入 `stepInput.msgs` 时，`SubagentRuntime.listManagedRuns` 返回其真实内存状态 `"completed"`，被 `!== "running"` 误判为宿主重启丢失；
  2. `packages/opencorvus/src/tool/delegate-agent.ts` 第 448–470 行对单目标 `delegate_agent(action="wait", session_id=...)` 成功完成时返回 `kind: "terminal_success"`（仅写入 `metadata.childSessionID`、不写 `metadata.allSettled: true`）并直接注销待投递唤醒（`retirePendingSubagentWake`），以及部分超时 `wait_pending` 已消费部分已完成子智能体时，旧 `runtime-context.ts` 仅检查 `action === "wait" && meta.allSettled === true`，导致已由 `wait` 同步消费的子智能体永远残留在 `expectedRunningSubagents` 中；
  3. `packages/opencorvus/src/runtime/subagent-runtime.ts` 第 998 行 `readPersistedManagedRuns` 在宿主优雅停机恢复后读取带 `ProcessExecutionInterruptedError` 的子会话时未将其归入 `"aborted"`（中断态），与未完成消息恢复态口径不一致。
- **根因修复**：
  - `packages/opencorvus/src/session/runtime-context.ts`：① `lostSubagents` 严格仅在 `!live || live.status === "aborted"`（内存中不存在或确因重启/实例释放中断）时报告，正常 `"completed"` / 业务 `"error"` 不再误报宿主重启；② `action === "wait"` 完整覆盖 `meta.allSettled === true`、单目标 `terminal_success`（`childID && meta.timedOut !== true` 及 JSON 输出）与 `wait_settled`/`wait_pending` 输出中所有 `status !== "running"` 的已结算子会话；
  - `packages/opencorvus/src/runtime/subagent-runtime.ts`：`readPersistedManagedRuns` 将 `ProcessExecutionInterruptedError` 与 `Message.AbortedError` 统一投影为 `status = "aborted"`，确保优雅重启中断的后台子会话跨重启可被精确识别；
  - `packages/opencorvus/test/harness-wave2-remediation.test.ts`：新增聚焦正向契约测试验证已正常完成待出队、单目标 `wait`、部分结算 `wait_pending` 与真实重启中断 4 类子会话的精确对账快照输出。

### 5.3 周期巡检遥测与阶段对比记录

#### T+30m 巡检（2026-12-15 17:54 +08:00）

| 指标 | Arm A（`Work · Mission + Continuous Goal`） | Arm B（`Code · Chat + Continuous Goal`） |
| --- | --- | --- |
| **服务与资源健康** | `127.0.0.1:15124` 正常；SQLite `59.80 MB`（WAL `27.87 MB`）；GPU `36%` / 显存 `4,770 MiB` / `45°C` / `146.75 W` | 同左（共享同一隔离服务与同一张 `RTX 5090`） |
| **持续目标状态** | `active`（`turnsAccepted = 0`，当前首轮协调与专家子任务运行中） | `active`（`turnsAccepted = 1`，`goal-controller` 已自动触发第 1 次无人值守续轮！） |
| **会话与轮次数** | `5` 个会话 / `54` 助手轮 / `96` 成功工具调用（`2` 失败） | `7` 个会话 / `200` 助手轮 / `282` 成功工具调用（`6` 失败） |
| **累计词元与 KV Cache** | `7.77M` 总词元（未缓存输入 `479.5K` / 缓存命中 `7.25M` / **KV Cache 命中率 `93.80%`**） | `14.27M` 总词元（未缓存输入 `484.4K` / 缓存命中 `13.67M` / **KV Cache 命中率 `96.58%`**） |
| **压缩与消息错误** | `0` 次压缩 / **`0` 次消息错误** | `0` 次压缩 / `1` 次上游 OpenAI 流式 `server_error`（`msg_g0VdrYfqb00wjBfLUOTM`，已在后续唤醒中无缝恢复） |
| **科研工程实质进展** | 已完成 `8` 个 `src/*.py` 模块、`4` 个 `tests/*.py` 文件与 `run_study.py`；Mission 坚持严格的阶段准入门槛——由独立子任务 `tsk_g00VdrTd0B008tT701H5`（`Verify CUDA Training and Recovery`）通过类型化产物交接（`artifact_read` / `request_orchestrator_decision`）完成全部 `pytest` 与跨进程 `1e-10` 恢复校验后才放行 Track A 全矩阵 GPU 实跑 | 已完成跨独立 PID `Adam 500+100` 与 `L-BFGS 100+20` 零误差（`0.0`）崩溃恢复实测收据；其独立审计脚本 `audit/check_study.py` 已从原论文 PDF 准确核出 Table 2 `3.63e-7` 真实损失值；严格遵守单进程 GPU 纪律，第 1 组 Track A 41,000 步 CUDA 实训已推进至 `5,147 / 41,000` 步，且未在无完整数据时伪造 `paper.pdf` |
| **可见桌面 GUI 复核** | `1440×900` 真实窗口渲染清晰，左侧项目树准确展示 Mission 与活跃子任务旋转态，底部目标与词元状态栏正常 | `1440×900` 真实窗口完整渲染 214 条长会话、`> ⚙ Goal controller` 独立参与者卡片与底部 `Active · 8 turns 110 steps · Cache hit 99% · ~147K` 状态条，零布局遮挡 |


