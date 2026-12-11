# 桌面 Cookie 安全补丁与依赖告警归属

## Recall

用户要求本人持续分批迭代当前版本，禁止子 agent、新聊天、额外分支或工作树；先完成根因与影响分析并落盘，再实施、保持可见 GUI（Graphical User Interface，图形用户界面）、进行真实 Browser Use 页面交互和原图人工复核、聚焦正向检查与已授权准确 openai/gpt-6.1-sol 流式真实任务，范围提交、最新上游普通合并和正常推送后继续。仅操作应用内浏览器 2，不操作原生桌面，不重启用户进程，不运行任何 UI（User Interface，用户界面）自动化测试。现有成对 auth.json/models.json 使用已授权，内容不得进入 prompt、日志、规格或提交。inbox-runner.ts、并行改动和原 171 项删除必须保留。

前批 1bded200534a492471aa677c882ef999bda9a2bd 已实际正常推送；62 次准确 Sol 流式请求、52 个成功逻辑活动、23 张原图与完整历史范围检查证明三轮统计不再随弹层切换为五轮。新起点 HEAD 376722896，217 条工作区状态，原状态/暂存差异/HEAD 已保存到本批私有 dependency-alert-reconciliation 目录。唯一旧源保护清单为前批 delivery-protected-manifest.json：69 数据库源、3 档案、3437 规范消息，全部永久只读；尤其 tab95/96 与所有已退役运行根不再绑定、重开、复制运行态或重新冻结。允许复用代码、公开输入和静态资产。

已读当前 AGENTS、07-panel 的静态资源归属、12 月 2 日 dependency-alert-reconciliation 的 Recall/告警根因与不改历史收据决定、12 月 11 日 review-script-bridge 的相同告警线索、当前发布记录、根 package.json/bun.lock、桌面 Cargo.toml/Cargo.lock、Tauri Webview 的真实 cookie 重导出、原 Rust 依赖检查器/库合同夹具、现有构建入口与私有输出参数。没有委托。

全仓搜索确认应用 Rust 无 PrivateJar 或直接 Cookie API 消费者；唯一锁条目 cookie=0.18.1 经 tauri 2.12.5、tauri-runtime 2.12.2、wry 0.57.1 引入。实际 locked/offline 全 target 特性树显示 default 依赖边，Cargo metadata 的实际特性集为空；cookie 没有名为 default 的特性。生产包、脚本和 CI（Continuous Integration，持续集成）未发现历史 evaluator requirements-lock.txt 的安装调用；benchmark 只引用其公开 profile。现有 check-rust-dependencies.ts 从真实 canonical 构建的编译产物绑定 rlib，而非另造一套 Cargo 依赖，适合扩展本批数据协议合同。

## 根因、影响与排除

### 可观察事实

本次真实 bun audit --json 实际退出 0 并返回 {}；GitHub 只读 API（Application Programming Interface，应用程序编程接口）实际返回 65 个 open 告警：64 个来自历史 product-quality-audit-20261031/codex-final/requirements-lock.txt 中 pypdf=6.1.3，1 个为当前桌面 Cargo.lock 的 cookie。不能把 Bun 的结果扩展为全部生态安全，也不能把 65 直接解释为当前 JavaScript 运行漏洞。

64 条历史收据保持完整原件，不升级、删除或在线 dismiss 来凑零。它们不属于当前应用安装图；未来手工重新安装旧 evaluator 的风险未在本批验证，不宣称旧 pypdf 安全。此范围沿用 12 月 2 日已明确记录的决定。

### 当前桌面依赖

[RustSec RUSTSEC-2026-0594](https://rustsec.org/advisories/RUSTSEC-2026-0594.html) 与 [GitHub 公告](https://github.com/advisories/GHSA-8wcq-xq25-7fhm) 将受影响版本列为 0.14.0 至 0.18.3 之前，修复为 0.18.3。问题是私有加密 Cookie 的随机 nonce（number used once，一次性随机数）在 Unix fork 后同线程、同 Key 的多个进程复用。公告明确 Windows 不受影响；当前特性图没有 private 能力、生产 Rust 没有该调用。没有证据表明本应用正在发生此攻击，不把版本标签当作已证明的利用路径。

12 月 2 日批次只修 glob 声明单源，明确没有更改原生发布输入；那是当批的范围，不是永久保留旧库的要求。本批对当前桌面锁执行官方补丁更新，降低未来特性变化的风险并收敛这一个生产依赖告警。直接触发是旧 Cargo 锁继续固定 0.18.1；Bun 审计不覆盖 Rust，旧批次正确排除当前可利用路径但没有更新该条目。升级只通过现有 Cargo 解析器，不新增直接依赖、版本覆盖面、兼容层或应用 Cookie 实现。

### 真实检查器与输出归属

原 Rust 检查器已提供生产编译单元、实际特性/配置、完整依赖闭包和 21 个正向数据/错误合同。它的 publicTestPki 却写入固定旧 .tmp-product-iteration/data-integrity 路径，越过 --output 的独占运行目录。该路径可能属于已退役数据；本批不得覆盖它。将公共 Rustls 测试输入改放当前独占 output 的子目录，沿同一环境变量传给现有夹具；没有第二套路径或后备读取。

检查器将加入当前生产 cookie rlib 的唯一绑定与两项正向协议合同：Set-Cookie 属性的解析/序列化/读回，以及 Cookie 请求头中的多个名称和值。它们是非 UI 数据合同，不操作 Webview、窗口、DOM（Document Object Model，文档对象模型）或截图。只验证本应用实际空特性集，不为测试启用原本没有的 private 能力；不伪称 Windows 验收证明 Unix fork nonce 修复。

### 公共合同与风险

不修改应用 UI、locale、HTTP（Hypertext Transfer Protocol，超文本传输协议）路由、权限、LLM（Large Language Model，大语言模型）工具选择、消息、调度、持久格式或 schema（结构）。不涉及数据库迁移。无调度/队列/唤醒/恢复/并发/终态异常证据；若出现，立即按共享机制横向审计，不能降格为局部问题。

风险是 Cargo 带入额外更新、编译产物误绑定或测试写入旧缓存。必须保存原件、审查完整锁差异和解析包集，使用当前实际生产构建的 cookie 单元、现有 profile/feature/闭包检查以及独占测试输入。Windows 原生编译/库合同与 Browser Use 的应用任务分别说明范围：后者验证正常产品流程，不替代原生库或 Unix nonce 验收。Linux/macOS 原生执行本批未证明，不扩展结论。

## 唯一实施方案

1. 先保存本批三个目标文件和差异；用 cargo update -p cookie --precise 0.18.3 更新现有桌面锁，完整审查解析变化。其它 Cargo 包若发生变化先调查，禁止无差别重解锁或回退共享工作区。
2. 扩展现有 Rust 检查器与同一库合同夹具，绑定实际生产 cookie=0.18.3/空特性集单元，保留原 21 个合同并添加上述两项正向输出；公共测试证书只写当前 output。验收不新增直接 Cargo 依赖，不写或运行 UI 自动化，不以版本/源码摘要替代实际协议输出。
3. 运行现有 canonical Overlay 构建与原 Rust 检查器。使用本批独占 Cargo 输出目录和已有 skip-dist-copy 参数，真实构建应用及其库，避免覆盖用户正在使用的二进制，不启动或操作原生窗口。检查器完整原始回执、实际编译/测试退出必须 join（等待原执行完成）；失败保留并修复根因后重跑，不绕过检查。
4. 新建隔离开发实例，经完整凭据/模型目录/实际请求模型预检后，在可见应用内浏览器本人提交公开业务任务，真实读取/加工/交付附件并逐张截图复核。当前前端无源码变化，可复用已核验静态资源；不复用旧运行态。产品任务不冒称证明 Rust nonce 路径。正常停止原进程、join、成对凭据退役、源字节相等、仅冻一次，再扩展只读保护链。
5. 相关检查和当前文档检查通过后精确提交；索引仅暂存本批链接。每次 fresh fetch、普通 upstream merge、审查完整待推集合并正常 push；只读复查具体 cookie 告警状态，不手动关闭历史告警，不创建版本、tag、Release 或 PR（Pull Request，拉取请求）。

## 执行状态

Cargo 原生命令正常退出，仅将 cookie 0.18.1 更新为 0.18.3 和对应注册表包校验值；其余 579 个解析包条目完整相等，cookie 的 source/time/version_check 依赖保持。检查器与原同一夹具已加入两项正向 Cookie 协议合同，原 21 项保留；公共 PKI（Public Key Infrastructure，公钥基础设施）输入只写当批独占 output，Windows 构建使用已有 skip-dist-copy 参数，不部署或操作原生窗口。三个原目标最初均干净，原始内容及差异已保存。

原生原命令 58310 仍运行：正式 Node 前端构建、当前服务器可执行与运行包、首启会话检查已经完成，进入独占 native-target 的真实 Rust 编译。未因等待而重启，尚未宣称原生合同成功。所有构建输出经实际解析，与旧保护清单的 72 个根（69 数据库/3 档案）无包含关系；构建清理的服务器目录也在明确工作区 dist 子目录，未发现该目录中有运行的用户服务器。

旧保护链原命令 5728→61d994/0：69 数据库、3 档案、3437 规范消息保持全部原事实。新开发实例入口第一次在模块加载期因复制时遗留 baseline/provider-drain.ts 路径退出 1，未创建运行根或发送模型请求；原失败保留。本地运行器改用真实同目录 provider-drain.ts 后，原重跑命令 54197 正常启动新源，tab98/60045 可见；成对凭据、完整模型目录及准确 gpt-6.1-sol 流式预检通过。复用的是前批正式构建且没有前端源变化的静态资产及原 Node 退出回执，不复用旧运行态。

本人已提交第一轮真实 READY、第二轮同进程业务修订和独立南区读取；原图 01 首页、02 READY、03 南区实际 77777 与准确模型已人工复核。第二轮仍在推进；最终 EOF、编辑/附件、完整规范行和产品阅读复核尚未完成。所有本批源码/规格改动尚未提交，须在本轮结束前清晰提交并正常同步推送。

原检查实际 Cargo metadata 已证明 cookie.resolve.features=[]，其 Cargo.toml 没有名为 default 的特性；tree 显示的是默认依赖边标签。新增检查器绑定初稿错误地期待 [default]，不能据该标签匹配编译单元。初稿已保存，绑定修正为实际空特性集；产品特性没有变化。58310 已加载初稿，仍须等待其原始退出并保留结果，再用修正后的原 checker 和新独占 output 完整重跑，不能把编辑源码当作该在途命令已经采用修正。

58310→ef66ea 实际退出 1；其 canonical-build 子命令实际退出 0，当前 Windows 应用完整编译成功（Rust release 7 分 34 秒）。原始编译事实有 cookie=0.18.3/[] 的 host opt=0 与 runtime opt=s 两个单元，应用为 opt=s；错误确实来自检查器初稿特性匹配，尚未执行其后库合同。修正后的完整重跑 8583 使用新独占 native-qualification-retry 目录、同一生产清单/锁和编译缓存，当前仍运行；不绕过原构建或替换为较小 checker。

新产品任务已完整通过：北区 3 个真实用户输入、21 个 assistant（其中 1 个真实压缩摘要），南区 1 user/3 assistant。READY、三次 ACK（2500/4825/7325）、同一进程/runID、EOF、自然 exit 0、当前 edit 精确修订客户确认、读回及两个真实附件通过。输出 1530 UTF-8（Unicode Transformation Format 8-bit，8 位 Unicode 转换格式）字节/1442 字符游标；HTTP 下载报告 459 字节和 CSV（Comma-Separated Values，逗号分隔值）91 字节均与源文件完整相等。原程序、公开输入与另一部门数据保留。

9 张原始 JPG（Joint Photographic Experts Group，联合图像专家组图像）人工复核：首页、READY、独立项目、第二轮交接、最终回复、报告、扩宽后的完整报告表、相对链接目标 reports/data/区域 #610.csv、返回报告并恢复链接焦点。06 为窄侧栏，金额列需要横向阅读；07 用真实分隔条扩宽后显示完整五列，不以窄图冒称完整表覆盖。规范 Message/Part/Tool request/outcome 在这些网页阅读前后全部行完整相等；生产完整统计和尾部 2/80 窗口均与 SQL（Structured Query Language，结构化查询语言）规范行一致。这是普通产品流程验收，不是原生 Webview 或 Unix nonce 测试。

新源正常 stop 后，原 54197→67c4e5/0：30 个准确 Sol 流式 HTTP200 请求全部 EOF，25 个逻辑活动全部 done，0 failed/aborted/retry；成对凭据副本退役、源 auth/models 字节相等。新源只冻结一次，原冻结验证 17419→898411/0，102 表/306 文件/559 跟踪/30 消息全部事实相等。tab98 与运行根现永久只读；加入旧链后为 70 数据库源/3 档案/3467 规范消息。

修正后的完整原检查器 8583→8b3297 实际退出 0；其 metadata、canonical-build、生产合同编译/执行、独立事件库构建/编译/执行九个命令全部退出 0。实际生产 Cookie 单元为 0.18.3、空特性集、runtime opt=s；23 项生产库合同（原 21 项及 Cookie 请求完整值/响应作用域 2 项）和 2 项独立 Windows 事件库合同全部通过。公共测试证书目录实际位于 native-qualification-retry/rustls-public-test-pki。Linux 交叉编译单元只激活真实依赖分支，未在 Linux 执行；没有原生 Webview GUI 或 Unix fork 验收结论。

公开证据归档为 [桌面 Cookie 补丁与真实业务复核](../../artifacts/2026-12-12-desktop-cookie-security-patch-review.zip)：保留 9 张原始 JPG、真实业务/完整统计回执、准确流式请求汇总、交付报告与 CSV、实际库合同原输出、锁变化范围和失败后完整重跑事实。凭据、模型目录、数据库、完整 Provider 输入、测试私钥和运行态不进入归档。提交与远端交付事实以本记录对应 Git 提交和实际推送回执为准；没有创建版本或发布。
