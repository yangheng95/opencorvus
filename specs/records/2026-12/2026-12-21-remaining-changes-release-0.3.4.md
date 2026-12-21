# 共享工作区剩余 191 项复核与 0.3.4 发布

## Recall

- 用户要求「把剩下的191项也彻底核对一下，该提交的分类提交并推送，该忽略的加入.gitignore，不要影响正在进行的并行任务。再发布新版」。沿用已授权的干净发布副本，只从已推送的 main 派发下一个正式版 0.3.4。保护真实改动、暂存区、并行任务及历史标签，保留 0.3.2 草稿。无委托。
- 已读 AGENTS.md、RELEASE.md、根和后端脚本、上轮索引恢复与 0.3.3 发布记录、调度 P246、任务控制面、数据与扩展架构、自进化研究和修复记录、站点分发生成器、项目元数据生成器和 Git 属性。全仓按历史缺失路径、控制租约授予及投递调用、安装收据与插件安装、研究脚本、目录生成和版本投影检索。版本增量从 v0.3.3 起逐项核对。
- 原清单以 8475e82f6 的本地逐路径记录为准。e26138a7d 与 cd9a22d1a 已接收其中五项，避免重复提交。其余为 171 个历史缺失、两项本机输出、六项租约实现测试和记录、一个安装器草案、一项网站生成元数据、四项独立研究脚本及一项研究记录。已另存索引、缺失补丁、原件和基准，预检缺失补丁可逆。按路径再次核对工作内容和暂存状态，排除后续并行写入。

## 原因、范围与实施顺序

1. 原始索引滞后已在上轮修复。磁盘实际缺失早于此次修复，12 月 12 日记录已有相同范围。57 个视频工程文件及 114 个附件在历史记录中仍有引用，单靠缺失无法认定删除意图。按用户决定处理，保留可回查证据。运行缓存和项目启动时生成的包内属性不属于产品源文件，根属性已定义相同的 Office 二进制规则。精确限定忽略范围，使用 Git 自身验证匹配与属性。
2. 调度写入重试并提前交还租约后，观察者时钟可能回到交还前。旧队首查询、详情和重排只读到期时间，跳过了共享获取路径已有的最后一次授予比较。核对同一投递记录、租约、授予和终态回执，验证任务、使命和会话的轮次及重开、普通和终态路径、唤醒、旧持有者、串行队首、并行容量及项目隔离。用真实隔离后端执行调度、租约、协议及持久化复验，检查所有权检查器。此次投递修复不改协议或存储结构。
3. 插件草案扩展了安装选项，但现有插件和模型供应商调用都未传入该参数，须保留原件并区分未完成工作。研究代码独立于产品，核查历史题导出、执行环境、实际检查器与离线评分，禁止启动真实模型或复用运行中服务。站点元数据由专家团源码生成，向全新私有目录重建并核对实际目录、可用包和元数据后分类。历史记录按事实单独审阅。不得以忽略源码或全局清理消除状态。
4. 分类提交，每次推送前拉取合并、复查完整待推送集合及验证。正式发布在已有副本执行，审阅主线增量、迁移与升级影响，维护唯一中英文更新日志，运行版本、文档、生成产物、相关单元检查与推送钩子。核验实际工作流、五平台文件、稳定通道、GitHub 和官网双语说明以及打包设置页。禁止改签标签、绕开检查、自动化界面测试或干扰用户进程。

## 扩展检查发现的测试问题

六组真实后端检查的首次结果为 70 项通过、2 项失败。任务等待用例将读取计数挂在外层 Database.use 的连接上，而 createTaskWait 通过 immediateTransaction 取得独立事务，导致监听器只观察到零次读取。另一用例以当前数据库副本伪装第九版，导致第十三版迁移删除旧索引时失败。已查任务等待实现、数据库事务上下文、各版登记表、旧索引定义、第十版补结算、第十三版索引变更、迁移备份与重开校验、总线和会话迁移测试。仅修复测试，用真实写事务观察重复登记、以原始九版定义和真实任务事实构造迁移输入，保留已结算、缺结算、尚未到期记录、备份及重开检查。无需修改生产迁移或降低标准。

- 用户明确要求「提交删除，并将相应历史引用指向删除前的版本」。以 351d45486a44b2e2a10736026a73efe45cfface0 为不可变来源，核对 171 个对象，分别处理文件、目录、链接和历史命令示例，避免重写当时的命令含义。
- 独立研究宿主的类型检查发现共享审计脚本在复制请求时漏掉必需的 origin。现行生产传输按会话保留用户或智能体来源，但脚本不在后端常规类型检查范围内，旧测试也只传会话和流请求。已查请求上下文类型、实际传输复制、观察器、共享调用与两组本机检查。仅补齐已有来源字段和正向验证，保留隐私过滤，验证本机并发流与类型，不发起付费模型请求。

## 分类与复核

- 5 项并行提交与原件逐字节一致。精确忽略 2 项本地生成内容，保留实物，Git 确认属性在包内外均生效。按用户选择为 1 项安装器草稿单独留存原件与补丁，在仓库换行规则下完整重放且再次核实没有并行写入后，以精确反向补丁移出工作目录。
- 6 项投递调整和历史记录按原始内容提交。校正旧测试后六组后端检查共 72 项通过，租约所有权检查覆盖 21 个所有者和 23 处获取点。1 份站点目录经干净主线的完整市场生成器复建，与待提交内容一致，静态分发检查核对 122 个包及其归档，含 5 个内置和 117 个可导入包。
- 单独提交 1 项研究决策记录及 4 个预实验工具。通过 Linux 隔离执行器实际校准八组历史父提交和修复版本，修复版本通过 107 项检查，保留预实验设计的 24 对样本位置。共享观察器修复后 35 项本机流式审计与请求关联检查通过，研究宿主类型检查通过。未访问真实模型或运行付费实验，离线验证不能判定学习效果。
- 用户确认删除其余 171 个路径。所有被删文件均在删除前提交中存在。已核对历史文档的逐文件链接和目录入口。另有六个第七、八版制作路径在删除前的主线历史没有对应文件，保留当时描述并指向实际存在的项目归档，未虚构文件地址。

## 历史材料

[宣传视频工程的 57 个文件](https://github.com/yangheng95/opencorvus/tree/351d45486a44b2e2a10736026a73efe45cfface0/script/video/minimax-h3-mission-promo)及[附件目录](https://github.com/yangheng95/opencorvus/tree/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts)都保留在本次删除前的提交。以下附件没有单独的完整路径引用，在此补列。

- [2026-08-12-overlay-ui-ux-mailbox-keyboard-after.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-overlay-ui-ux-mailbox-keyboard-after.png)
- [2026-08-12-overlay-ui-ux-mission-create-after.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-overlay-ui-ux-mission-create-after.png)
- [2026-08-12-overlay-ui-ux-mission-create-manual-after.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-overlay-ui-ux-mission-create-manual-after.png)
- [2026-08-12-overlay-ui-ux-scheduled-after-2.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-overlay-ui-ux-scheduled-after-2.png)
- [2026-08-12-overlay-ui-ux-scheduled-after.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-overlay-ui-ux-scheduled-after.png)
- [2026-08-25-cartoon-artifact-reference.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-artifact-reference.png)
- [2026-08-25-cartoon-creator-pain-end-v1.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-creator-pain-end-v1.png)
- [2026-08-25-cartoon-mission-compass-reference-v2.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-mission-compass-reference-v2.png)
- [2026-08-25-cartoon-research-development-handoff-reference.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-research-development-handoff-reference.png)
- [2026-08-25-cartoon-robot-reference.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-robot-reference.png)
- [2026-08-25-cartoon-single-agent-reference.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-single-agent-reference.png)
- [2026-08-25-cartoon-squad-chain-reference.png](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-25-cartoon-squad-chain-reference.png)
