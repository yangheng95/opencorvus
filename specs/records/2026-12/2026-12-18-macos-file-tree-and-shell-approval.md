# macOS 文件树原生依赖与终端命令授权

## Recall

- 用户反馈 Mac 上应用内文件树打开报 HTTP（Hypertext Transfer Protocol，超文本传输协议）500。另外，运行任务时即使 Full Access 仍弹出应用内 Bash 授权框，未见提权提示。两条路径分别排查。无委托。
- 验收目标为实际打包模块能解析文件身份、普通目录列表正常、普通命令由 Full Access 自动决策、必要的沙箱外请求有准确依据。保留物理路径边界、拒绝规则和用户明确的沙箱限制。Windows 主机有 Ubuntu 子系统，尚无用户 Mac 诊断日志和本机 macOS 环境。不会把跨目标装箱当作 Mac 运行验收。
- 已读当前 07-panel、05-config、security-permission 架构，docs/packaging.md，10 月 25 日物理路径修复、11 月 9 日目录错误、12 月 8 日授权、11 日实时模式、13 日命令提权及 18 日发布记录。已查文件树与 Finder 两个入口、FileRoutes、File.list、Filesystem.realpath、readFileEntry、运行包解析、build 与 build.local、原生复制/签名检查、锁文件、file-error-contracts、filesystem-realpath、driver-payload、permission-fast-path、permission-two-mode 和 shell 提权测试。全仓检索 koffi、artifactRuntimeNodeModules、File.list、permission_mode、permission.asked、require_escalated、PermissionOperation 的实现和调用。
- 遵守仓库约束。仅本项文件，两个有并行差异的索引只暂存本条。无界面自动化、无模型凭据、无用户环境改动、无发布。非界面用聚焦正向测试，界面如改动须在可见真实开发页面本人看图复核。文档检查、范围提交、同步上游并检查全部待推提交后正常推送。

## 修前证据、影响和计划

1. 文件树走 GET /file，原生 Finder 走 open-path。列表在枚举前用 isPathAllowed 校验目录与目标的物理路径。15d98f5b0 为保留可移植操作系统接口（POSIX）文件名中的反斜杠，已让非 Windows 的 realpath 调用 Koffi 加载系统库，但编译仍将 koffi 外置，构建只在 win32 加入运行包。实际执行打包清单函数，darwin、linux 的 x64、arm64 均为空，Windows 有包。开发安装有依赖，原编译探针又只在 Windows 跑。缺包异常走 serverErrorResponse 的 500，改权限或重试无法安装原生依赖。影响桌面嵌入服务与命令行的共享路径读写。尚待独立编译验证，用户机器上是否还有其他异常未知。
2. 保留现有路径与错误契约，改唯一运行包清单，按目标选择锁文件已提供的 Koffi 3.3.2 平台包。增加所有交付目标正向清单检查和在安装目录外运行的原生文件身份检查。核验真实 macOS 两架构的依赖复制与解析、本机和 Linux 编译运行、实际目录读取。风险包括平台错配、开发依赖掩盖、链接身份被改变。
3. 命令路径为 permission-mode → 项目配置 → EffectiveConfig 取所属项目 → PermissionAuthority。普通 full_access 自动记录 full-access-policy。内建 bash 的 require_escalated 带 justification，当前 requiresExplicitSandboxEscalationApproval 将默认 workspace-write 与显式限制都映射为 ask。Mac 默认后端 seatbelt 走此路径。授权投影带有结构化 scope.resource，PermissionOperation 只显示 command，PermissionRequestContent 将完整范围折叠并展示有效 ask 模式，主视图无法解释为何需要确认。用户原请求是否带这个字段未知，先用相同命令与不同配置验证。核对应用界面、命令行、父子会话、任务与持久授权共用入口。仅在用户授权下改变默认提权策略，否则保持现行安全合同，修正提权事实展示。显式限制、拒绝、历史请求、实际调用身份保持。
4. 无新增接口、数据库结构或历史数据迁移需求。没有观察到调度、队列或任务执行轮次异常。验证采用隔离数据及本地流式调用，分别列出原生执行、服务响应与页面证据范围。

## Recall 补充与实施定稿

- 用户确认报错无需启动会话。先请求真实服务的根目录列表，核对零会话，再做有会话的命令验收。
- 用户确认是 Bash，并明确选择「Full Access 下默认沙箱的单次提权也自动放行，显式设置的限制仍需确认」。仅更改共享的提权决策，按 Sandbox.resolvePolicy 的 modeSource、networkSource、内核隔离、显式路径限制和预设来源判定。保护显式 auto（其 modeSource 也是 default）、环境变量、网络和路径限制、命中确认规则的提权。保留普通命令的原沙箱、拒绝规则优先级、其他模式、历史确认与单次调用的 justification 校验。删除本函数无调用场景的 process.cwd 后备值，唯一调用已强制校验当前项目。默认 full_access 也受影响，单次提权可使用宿主文件和网络，需在双语授权提示与当前架构中明示。对仍需确认的内建 Bash，通过真实 scope.resource 展示原因，不解析摘要。
- 用户追加「关于」文案，表达 Harness 完全独立构建、不基于任何其他 Harness。全仓检查 about.self_built 仅 ConfigDialogHost 展示，两种语言置于现有字典。改中英文，保留作者、链接与开源许可。在隔离开发服务可见页面核对正文、文件树及授权显示。
- 已查 permission/authority、policy-rules、invocation、sandbox/index、tool/bash、effective、权限请求账本投影、任务及独立会话的交互、PermissionRequestContent、PermissionOperation、两种语言及 07-panel 的完整输入展示合同。单次提权与显式策略将用真实账本及命令验证。

## 实施与验证

- 同一份 Linux x64 编译程序调用 Server.App 的真实 GET /file?path=。安装目录外的同一 Git 项目含 documents 和 notes.md，分别用空白数据目录。原清单返回 500 UnknownError，直接执行同一 Filesystem.realpath 报 Cannot find package 'koffi'。加入修正清单的文件依赖后返回 200，真实目录在前、文件在后，物理路径正确。两次均直接查询数据库确认 session 表 0 行。探针按共享编译配置及外置依赖编译，未执行完整发行安装器。
- 实际用 copyRuntimeNodeModules 和 validatePackagedRuntimeNodeModules 复制解析两个 macOS 和两个 Linux 目标的 Koffi 3.3.2 与原生包。系统 file 工具识别 macOS arm64 与 x86_64 两个 Mach-O 共享库。Windows 运行隔离编译程序读取实际文件并校验 Windows 原生命名空间地址、物理路径与内容。未在 Mac 实机运行。
- 先执行授权测试，默认沙箱场景如期复现 ask，其他 7 项通过。调整后首次并行跑旧测试触发 5 秒超时，延长命令超时重跑 14 项通过，随后增加只读、敏感路径、预设和另一架构的用例。以下命令均在 packages/opencorvus 执行，两个集合有交集。
  - `bun test test/script/packaged-file-entry.test.ts test/util/filesystem-realpath.test.ts test/server/file-read-identity.test.ts test/server/file-error-contracts.test.ts -t 'file identity ships|compiled host resolves|physical paths preserve|cold file readers|directory listing publishes|project read publishes'` 20 项通过。
  - `bun test --timeout 90000 test/permission-two-mode.test.ts test/permission-fast-path.test.ts test/sota-harness-unified-shell-ptc-escalation.test.ts test/script/packaged-file-entry.test.ts -t 'file identity ships|compiled host resolves|single-command escalation|Pillar 5|uses Full access|full_access non-MCP|a matching allow|static deny rule|a projected delivery'` 25 项通过。
- Windows 隔离 dev serve 39764，首次 /file 返回 200，同一项目 /session 返回空列表。可见 http://localhost:39764/ui/ 从欢迎页点 Browse files，展开 Documents，人工截图复核 hello.txt 与 notes.md。中英文「关于」均完整显示独立构建说明，通用设置提示说明默认沙箱单次命令的权限范围。
- 使用本机受控流式模型服务生成同一条 echo OC_SHELL_OK 调用，通过真实会话及工作入口检查工具输出、授权账本和界面。普通及默认提权均退出 0，决策记录为 full-access-policy，提权命令明确标记 escalated。显式 workspace-write 的授权记录和 Work 待确认弹窗均显示申请原因及原命令。观察后取消自有测试会话，未授予长期权限。移除隔离项目的显式模式后再走 Work，同一命令退出 0 且自动放行，已看图。未使用真实模型凭据，未在用户个人数据上运行。两个隔离服务正常退出。
- overlay 的 build、check:i18n、typecheck，opencorvus 的 typecheck，根 docs:check 和 check:architecture-index 通过。仅为源码交付，现有安装包需要重新构建和安装才包含修复。
