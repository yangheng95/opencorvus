# 已完成 Task 的命名、归档、恢复与成果读取

## Recall

用户要求本人持续分批迭代直到明确停止，不用 Codex 子 agent；完整现有 auth/models 与精确 openai/gpt-6.1-sol 流式请求不限已授权。每批先读代码、契约、历史，完整根因与影响分析落 specs，再有证据修产品；真实开发 /ui 桌面交互、截图本人复核、聚焦正向非 UI 检查，范围提交、fresh fetch/普通 upstream merge/全 pending 归属、正常 hooks push 原句柄 actual exit 与独立远端保护，然后下一批。禁止 UI 自动化、负向核心测试、可变源码摘要/EOL 验收门槛、伪消息、Host 流程 gate、凭据泄漏、额外分支/工作树及操作用户现用进程窗口。不把健康路径或本地工具故障称为产品修复。

上一批修本批隔离验收运行器：seed Git 提交早于 bootstrap，漏记三个初始化策略文件；修正为完整 bootstrap/Provider 预检后正常限定提交三个策略文件，确认干净后创建同业务 Task。第一轮真实澄清及恢复、第二轮原始明确许可、原始失败、两类正式快照、独立 Tester、本人私有原 checker/CLI 和桌面/六下载均保留。两轮234精确Sol流、229逻辑done；最终 Task epoch1均completed。首轮 managed merge 经原恢复成功，第二轮自然走编排器 primary 开发/提交/当前项目快照，未冒称 managed Task 重跑；另现有生产 Worktree/PDF 两正向测试13断言 actual0。产品代码未改。

八文件 ee7942e47df468c724941f91753ee5e3fd417c29 已提交675f1d/0；fresh fetch9d4a58/0、普通merge7fd2f8/0、全pending8bdbbb仅该提交；正常push原44959→95705c actual0，全部hooks/secret0。独立6bd072/0确认remote/upstream/HEAD一致、0/0、index空、179状态、五当前用户索引、479 ZIP成员完整bytes。74a8b1首次独立检查因另一授权发布继续更新自己的spec而停止；实际06a2f0 diff仅该发布的CI进展，修工具后不再把外部作者活跃文件设冻结门槛，原观察和失败保留。728315一次本地inline Python括号错误，随后直接读取已生成diff，不归产品。

库存首轮source89372→f456e0/0、observer42838→f9fb16/0且3cc582 health200；第二轮source19881→a1e51e/0、observer53037→f63ffb/0且36e2fc health200，成对授权副本退役/源bytes保持。最终61489→e5b147及post31458→a386c3均actual0，首轮92表149文件3599052B/145完整消息/98 Git元数据；第二轮92表76文件1109281B/29完整消息/64 Git元数据、原Git/三下载分别保持，完整旧链通过。最新安全入口只用 inventory-task-delivery/verify-originals.py 到新输出目录，不重开、重跑、重冻任何源项目。

共享main另一授权发布已到0.1.60准备提交83d835，版本metadata/根日志/发布spec是其范围；本批不介入Release/tag/CI。原178状态增加该活跃发布spec为179；完整保留其更新和三索引发布入口，后续只暂存自己的入口。旧同批Chrome241807987有列表残留但get/claim/close均Debugger unattached，未操用户Gmail窗口强行处理；新994关闭后62400列表为空，业务服务均已正常停止。

继续已读 computer-use 与 benchmark-debug-template 技能。本人承担全部调查实现验收；不使用当前环境列出的旧审计agent。此次暂不需要新增模型调用，历史 Task 是上一批真实自然消息/工具/成果的完整副本，不伪造新的执行成功。

## 已读事实与全仓搜索

orchestrator.ts公开PATCH/task/:taskID/title对trim后1–200字符校验；PATCH/archive以当前用户surface/requestID写既有归档合同，restore描述明确不重新启动。task-api.setTaskArchived对非终态先取消、等待真实ingress和Session工作结算；已完成Task只结算现有owner并写time_archived/TaskUpdated，restore写null，不改epoch或业务终态。updateTaskTitle只写Task title并发布真实事件。engine_task没有directory列；Task root Session.directory是唯一执行/Artifact目录authority，Project.worktree持有项目文件位置。不能只搬Project而遗漏root Session，更不能改原任务的创建请求、消息或完成决定。

已读07-panel exact taskID retained reader/active普通列表/分页/本地归档选择清理契约；services/task同一API authority、taskScopedPath、settleArchiveState和verifyWorkLedgerArchiveState，archive确认后由原选择清理，restore确认后普通loadTasks。renameTask对原目录写trim后的title、确认提交后刷新失败保留原错误。main.tsx唯一重命名200字符Dialog及Work Ledger归档入口，settings/ArchivePanel与restore-archived-work共用Task恢复服务；不另建状态。触及task-rename-service.test.ts为纯服务transport输入输出与错误契约测试，没有DOM/渲染/截图；未运行UI自动化。若后续检索发现UI自动化，按仓规删除对应路径，不运行。

读task-project-archive及12月1日archive-resume历史，后者为ZIP查看/会话中断续做，不是本次Task归档状态流程，不能重复造ZIP查看器。Task项目ZIP沿当前gitSourcePaths/ignore/runtime filter和真实七份execution flow投影生成；可作为恢复后可读性补充，不新增协议。task-artifact/store使用当前root Session导出的primary目录和稳定受控文件验证，完成状态不代替资源身份。

历史只读Task view沿完成DB副本和0请求审计，但读取原primary项目；本批会执行可逆归档/恢复及可能项目导出，因此改为完整独立项目副本：从上一批第二轮已冻结文件和Git元数据、已冻结DB创建新root，只在新DB按已读权威搬迁Project.worktree及Session.directory，保留Task/Message/Part/完成决定/Artifact身份与payload。生产TaskArtifact新runtime路径沿同一root authority解析，不访问或写原目录。仅用于隔离验收，不是数据迁移/兼容实现。启动前真实Task Recovery候选应为空，所有历史Prompt已终态；若与事实不符先调查，不启动模型或隐藏请求。初次预检调用中f0139f误猜route/task-api.ts、29a3e3误猜attachment-store路径，实际入口已由rg --files确认为orchestrator.ts；不以本地路径错误判功能缺失。

## 目标、现象、影响和实施方案

当前尚未发现本批产品缺陷。目标：原生页面将唯一已完成合成Task重命名为含中文/空格/[]/%/_/emoji的精确标题；保存后header/sidebar/Task查询保持同一taskID与trim后标题。真实归档后普通工作列表按合同收敛、设置归档区能找到同一Task；按原exact Task URL可读历史和归档提示。设置恢复后回到同一Task，原completed epoch/terminal/完成决定和全部真实29条消息保持，原正式七文件快照中三核心交付资源仍完整可读/可下载。实际GET与生产持久化事实验证title、time_archived、身份和终态，原生截图本人判断布局/焦点/错误/当前语言，不写UI断言脚本。

先按当前0.1.60源码用Node运行Vite build到本批新Temp目录；只由真实开发server-runtime通过/ui提供，独立Vite服务器不启动。新mirror runtime不复制auth或models，不请求Provider；RealProviderAudit预算0用于证明归档/恢复本身的实际执行边界。没有新Task、Prompt或续作输入，也不以0请求视图冒称新模型端到端任务。若确需新业务执行，另补先行方案并使用用户既有无限精确Sol流式授权。

复制后先核对实际Task/board/progress、全部完整Message/Part、snapshot实际路由与三核心bytes，保存新环境搬迁差异和初始Git/DB事实。无误后本人操作临时Chrome页面；只改新副本元数据，不删除任何Task、原件、用户项目或旧运行。rename/归档/恢复的预期数据变化与已完成终态分开核对，保留所有自然事件；不把归档列表移除当删除，不把恢复当重新执行。所有产品文案、控件、无障碍名称接当前语言，必要中英切换后恢复中文。

发现任何排队/调度/唤醒/恢复/并发/终态异常立即按共享机制横审全部生产入口、Task/Mission/Session occurrence、正常与终态、重试重启/串并行/多项目，不凭一次通过降级。发现具体产品问题后先补可观察现象/触发/数据控制流根因/旧路径遗漏、全定义调用/同义/公共契约/数据/测试/文档/交付/风险，才实施修复；没有根因不预写补丁。纯服务若需改动写聚焦正向测试，UI仍仅真实交互/截图。

完成后正常停止新view原句柄、确认0模型与真实结算，生产MessageStore/全表/文件/Git/trace一次封存；原完整安全链到新目录复核。所有本批修改范围提交、最新上游普通合并/全pending审查、正常push及独立远端/用户进展保护后继续下一批。未知项为新镜像目录/namespace完整解析与真实页面行为，尚未启动，不预称已达成。

## 实际新副本与桌面流程

15dcfd/0保存ee7942e47初始main、179原状态及五索引；Node构建原98864→7ea0ed actual0，当前0.1.60 main-Bi-a2sbT.js2720628B（9a7b47实际文件长度；不用构建输出的四舍五入尺寸推定精确bytes）、71秒，到本批新Temp目录而非另起Vite服务。只从上一批第二轮冻结DB/文件/Git复制两项目、四Session，只改新DB的Project.worktree和Session.directory；12个attachment blob/metadata经实际AttachmentStore.resolveAbsolute派生新DB namespace后完整复制，未绑定原primary或复制凭据目录。原view98127/pid36860，bf8d3b ready50766，root opencorvus-test-run-XUC0LM/runner-36860-mbPcBB/task-retention-handoff-view；原Task recovery candidates空。

原57301→2ffd99 actual0：真实Task与原Task全字段相同（仅当前directory按已声明搬迁）；四session29完整消息逐项相同，实际七正式资源路由各HTTP200/完整bytes与冻结源相同，原终态epoch1/完成决定保持。回读工具初次等待较长但没有采集逐阶段耗时，不能判产品性能或调度故障；ef8edb/91b4de health200、160b61/0实际Prompt0且逻辑调用仍历史64，b21361/0当前dev.log无内容。原65595→e96a7e actual0再次完整保护两Task及全旧链。

本人新临时Chrome241807998使用50766原taskID页面，当前0.1.60真实构建；因为按计划没有models/auth，Composer如实提示模型配置暂不可用，可读历史，不误报成产品凭据故障。旧绝对来源路径保留其真实历史，未点击以避免触及源；本次只验当前Task正式资源与元数据。正常重命名Dialog输入首尾空格和库存复核 [已交付] 100%_lab 🪶，按Return提交；稳定截图显示header和两侧栏入口统一trim后标题，原完成时长8分35秒保持。

本人在同一Task菜单点归档，普通选择清到/ui起始页，后续稳定截图确认普通列表已收敛（首次AX尚有旧行是中间态，不以此报缺陷）。设置归档区显示1条精确Task、新项目路径和归档日期；真实打开按钮回到原taskID，已完成/8分35秒、原历史和三核心成果仍可读，归档提示与输入禁用正常。46308d/0真实Task/新DB回读time_archived=1796324946563，title精确、原executionLifecycle和completionDecision完整相同，历史64逻辑记录/0Prompt owner保持。

随后本人设置归档区恢复该Task。稳定截图archive-restored-settled.jpg显示已恢复精确标题、0归档和空状态，返回应用后Task同名重回侧栏、原完成状态和成果保留；早一张恢复截图尚在旧行中间帧，保留但不作为最终结果。本人展开正式JSON截图复核七positions节点、14异动、42/29/26/45清楚可读。尚待恢复后的持久化与全部原资源/消息复查、下载、停机和交付；目前未发现产品缺陷，没有改产品代码。

## 恢复后复核与一次封存

e701fa/0实际Task/DB恢复time_archived=null，精确新标题保持、原epoch1/terminal/完成决定逐项相同，历史64逻辑活动和0Prompt owner保持。0d8dab/0真实完整回读29消息/170Part、62工具请求/62结果/45进展及64 Provider请求/结果，与冻结源各行完整相同；七正式资源逐份HTTP200/完整bytes保持。本人原生下载stock_reconcile (2).py2739B、库存对账 [v2] 100%_lab (2).json1245B、库存对账说明 (2).md2762B，完整bytes与正式原件相同，并复制保存。Chrome998关闭后二次50766清单空；当前中文保持。

归档中header仍可打开持续目标入口，本人追加代码调查ContinuousGoalControl：readOnly使create/complete转详情或about、所有提交修改和预算控件使用同一readOnly约束；没有实际创建目标或复现越权，不能仅凭入口按钮可见报缺陷，也未新增Host流程门。此项未单独做新一轮UI操作，不冒称已完成Goal全验收。

813024 health200后只停止本批view；原98127→db1195 actual0，实际0模型请求且audit未触发预算，55e553/0生产MessageStore四session29完整消息，650eb7/0一次封存92表62文件3061890B、64 Git元数据及两trace。最终保护原35792→b3279f actual0，完整新DB行/所有文件/Git/消息、三下载和inventory父批全安全链通过，没有重开、重跑或重冻任何源项目。该命令尾部另读取Node资产长度，整体原退出0和最终passed报告分别保留，不从单一尾部命令推断检查通过。

共享main此期间另由已授权发布工作正常推进c7d6eefdc2aa5afb12a49c82338a0991a58353b2且upstream一致；8df27a审查为Host RPC lifetime修复、聚焦测试、04-extensions架构和该发布证据/日志七文件，不是本批修改。当前Task标题/归档/恢复、UI组件和资源reader未受该提交影响；本批0模型视图不验收其RPC执行合同，也不介入发布或混入其文件。后续只提交本批spec、三索引入口、artifact README/两本人截图/证据ZIP。尚待文档检查、精确暂存提交和正常上游同步推送；没有产品缺陷时保留健康证据，不虚构修复。

0f2961/0精确准备八文件/五用户索引保持；文档3f5e15/0确认354 ops/26 groups，45c07f/0确认20 current架构索引。归档与下载已经实际通过，不新增模拟测试或UI自动化。后续提交推送的真实身份/原句柄收据由下一批Recall承接，不预填未知结果。
