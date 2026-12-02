# 真实 CSV 对账代码任务验收

## Recall

用户要求本人持续迭代直到明确停止，不使用子agent/委派/额外分支或工作树。精确openai/gpt-6.1-sol全部流式，现有auth/models成对授权、不限制请求。先调查和方案落spec，再实际修复/交互/截图本人复核；禁止UI自动化，非UI改动用聚焦正向测试。范围提交、fresh fetch普通merge、全部pending归属审查、正常hook push原exec0、独立远端/用户原bytes/历批原件核对，然后下一批。不能只写验收记录代替真实产品工作。

起点main/origin/main 5b9c72045552f3f21e2d6bdb1aa7a1c3f46cb863。上一批修vis-timeline8.5.4 PointItem原生适配右宽只用dot的问题，根ESM/CJS改同一已测量完整this.width；两个7行hunk、Bun patch登记、无host补偿。原生中英Fit all/缩放重适配/首末选择/CSV实际核对通过。13文件27ZIP成员1387111B/ZIP854717B+两JPG；push5473→8822b9/0、独立46847→12f1a7/0，HEAD/upstream/远端一致0/0/index空，用户178原状态和五索引bytes保持。最新安全保护链timeline-point-label-bounds/verify-originals.py，旧真实Sol时间线6物理/5逻辑done，12组36项/92表26文件/2sessions7完整消息/Git/四trace及全部更早证据冻结不再追加，禁止下一HEAD重跑旧verify-delivery。

本批从交互产物切换到实际代码修复完整链路，不预设OpenCorvus有缺陷。已读edit/write定义与描述、FileTime锁和源码快照/差异事件、Bash真实shell/UTF8分流/退出码/后台租约合同，CodeArtifact、DiffArtifact、FileEditorPane及07架构1830段。当前普通工具直接提供给模型，不能为验收另加工具白名单/host路由。edit要求先Read，真实输入经decodeUtf8Text、FileTime和Format再发文件/Watcher事件；write保存源快照，UI沿真实tool metadata/file targets阅读。当前代码导出/语法依据声明language，作者filename保留，CodeMirror拥有查询/焦点，文件编辑器拥有实际保存/读取，不合成消息。全仓路径检索发现bash-live-progress.test.ts属于非UI生产输出测试，未运行；未命中当前Code/DiffArtifact UI自动化测试，不扩大扫描或引入UI断言。

## 检查一：真实代码修复与命令执行

创建明确隔离的合成Python对账项目，seed含故意错误的src/reconcile.py、只读tests/test_reconcile.py和UTF8 BOM交易CSV；这些是任务输入，不是预设OpenCorvus产品bug。本人通过真实/ui持续目标让精确Sol读取、修改唯一模块、运行真实unittest与CLI，生成outputs/对账结果.json，不委派/建Task/执行真实财务交易/联网上传或发送消息；不让模型改验收测试与输入，也不让模型提交Git。无需第三方Python依赖。

12条合成记录含7sale/5refund，订单前导零、两币种CNY/USD、部分退款及0.045/1062.925的逐行half-up舍入。每行金额=单价×整数数量×(1−折扣)，Decimal逐行四舍五入到分；sale正、refund负，按币种独立加总，不跨币种相加。CNY gross3885.20/refund2214.74/net1670.46/7行；USD gross139.02/refund18.04/net120.98/5行。API reconcile(path)输出records（record_id/order_id/currency/kind/net_amount字符串）、by_currency的sale_amount/refund_amount/net_amount/record_count，顶层record_count12；原输入顺序与订单身份保持。重复record_id明确ValueError('duplicate_record_id:<id>')正向错误契约。CLI接受输入/输出路径、创建合法JSON并成功退出。正向unittest覆盖完整币种汇总、逐行舍入与符号、身份、重复ID错误、真实CLI。外部独立checker重算与核对，完整保存起始故意失败与最终真实输出，不把sample初始失败报成OpenCorvus故障。

## 检查二：真实交付阅读与问题调查

模型自然完成后本人实际打开变更模块与JSON文件，查看diff/来源/命令结果，使用真实文件预览和下载核对原件；截图本人审阅。并行只做独立日志/代码读取，无子agent。任何OpenCorvus问题必须先补根因/触发/数据控制流/旧路径/定义调用/公共契约/数据/测试/文档/交付风险再改，不能凭模型自述或最后错误状态定因。若调度/队列/唤醒/恢复/并发/终态异常，立即横审全部生产Task/Mission/Session轮次、终态/重试/重启/串并行/多项目，不以单例通过降级。

隔离runtime继续完整auth+models成对复制，先credential usable/catalog精确投影/实际请求精确model+stream验证，密钥不得进log/spec/prompt/commit。observer stop并join0且服务仍ready，再service stop/join0；完整DB所有表、root文件、消息、Git和四traces只冻结一次。输入/tests原bytes必须保持，真实模型修改模块和输出不预先代做。只读候选无auth/catalog/模型，所有真实原件保护链延续。若任务全通过还需继续查阅和体验直到有证据的产品改进，不以只增加记录交差。必要代码/types/构建/i18n/docs与最终范围提交/普通merge/push/独立核对不能替代视觉。版本/schema/发布均不预设变动。

## 实施前根因、影响与方案：多行工具字符串

真实代码任务已自然完成：21次精确Sol流请求全部HTTP200/EOF，20逻辑活动done、无重试。本人独立运行5项真实unittest及CLI均0，完整12条记录及币种汇总与预计算结果一致；输入及测试原bytes保持，原生下载JSON2174B与实际输出完全一致。模型实际只patch模块+49/−6；首个命令已存在的.gitignore/.gitattributes/.opencorvus由项目bootstrap生成，不归因于模型。observer47809→d8b28b/0且当时服务health200，再runtime17070→6d9432/0，成对权限副本已退役、源auth/models原bytes保持。原件冻结92表、35文件218875B、两session及完整消息/四trace/Git；不得重开或追加业务以隐藏起始故意失败。

可观察问题为原生截图business-failed-test-diagnostics.jpg：展开首个失败unittest真实输出，stderr约占余下72%列且继承比例正文字体，Python栈帧、源行和波浪/尖号指示的字符位置难以对齐。触发点是Bash的规范stdout/stderr JSON字符串进入ToolPayload可读投影。根因在PayloadValue统一以span显示所有标量，msg-tool-value仅保留换行而未选择等宽字体；msg-tool-field默认保留28%键列。旧原始/非JSON pre已等宽，但JSON解析后绕开该元素；旧容器窄宽规则只在40em以下堆叠，桌面不会触发，扩大全文高度也不改变字体或列宽。不是Bash分流、退出码、持久化或模型测试失败丢失。

已全仓检索ToolPayload/类名/toolPayloadText及调用，覆盖InlineToolPart的输入、输出、元数据、read-note、实时结果，CardParts结构化响应、ConversationSearchDialog原始展开和conversation-ui唯一展示状态；07架构3550/3958/3987段与历史2bfefa795、a0af0edd3、5d06a2c4b。共用递归JSON reader是唯一修改所有者。当前相关路径未发现ToolPayload/InlineToolPart/messages UI测试；不运行或新增UI自动化。Bash源码、协议、持久化、调度、Provider、数据格式、语言目录、版本和schema均不需改动。没有发现调度异常。

方案：在同一PayloadValue内按字符串真实换行（CR/LF）选择原生pre，文本直接使用原value，单行/数字/布尔/null继续既有标量路径；字段直接含此多行pre时复用已有嵌套对象的全宽堆叠规则。不按stdout/stderr关键词匹配，不另解析协议、不复制输出或增加状态/滚动所有者。现有pre的等宽、pre-wrap、anywhere规则负责长行，允许软换行而保持原字符和缩进。根标量及任意嵌套字段同一递归契约。现有Raw/Copy/搜索/展开/阅读位置仍由原状态和原值持有。

影响为所有已解析JSON中的多行字符串（含输入、元数据、结构化响应）统一全宽等宽阅读；单行自然语言保持原字体。风险是多行自然语言也会呈现等宽及增加纵向空间，这是保留作者格式的明确选择；极长行仍按容器软换行，不保证终端固定列数或CJK字宽一致。不新增库/接口/双源。更新07公开阅读契约。纯UI改动只用真实页面交互和截图本人复核，不新增非UI仿实现测试；types、Node构建、i18n、docs仅辅助。只读副本原DB、无权限目录、0模型，原生验收失败输出的完整文字/缩进、输入多行命令、普通字段、Raw切换/回到可读、折叠/展开、中英文及原件保护。验收后范围提交、fresh fetch普通merge与正常push并独立核对，再继续下一批。

## 实际验收与限制

UI types40710→45d63e/0；Node Vite build86133→195fb0/0，完整candidate-build.log保留、实际1m5s；i18n08abcb/0（2语言3526键）、docs8f1d3a/0。生产MessageStore实际复查e6faeb/0：两session22完整消息。上一上下文末次freeze调用输出丢失，但原DB/文件/消息确已冻结；不补造其原exec退出状态，以本次真实生产读取和完整字节/行比对复核。

首次私有UI目录复制误判packages/dist-vite，实际目录为Vite root src相对的packages/overlay/dist-vite；复制532380/1、首次viewer9f5bfd/1完整保留。修正目录后重新复制同一成功构建并启动原dev server复核，不另起Vite。候选42634/Chrome241807261/53662：真实首组8操作展开、失败unittest输出全文，中英文稳定截图本人检查，stderr键上置、完整宽度等宽，Python源行和~^指示连续可辨；空stdout和退出码1保留。Raw显示原JSON及回执，返回Readable保留原字段。折叠后实际滚动有界输出，读到第四失败与FAILED(failures=4)，没有把真实原业务起始故意失败藏掉。普通command/description单行仍键值两列；实际独立有理数复核多行Python输入呈全宽等宽、description仍普通字体。英文完成后恢复简中。首次展开动画帧单独留存，不作为稳定验收图。

只读候选无auth/models、无资源投影，原exec42634→947fa3/0、0请求；失败目录试启动同样0请求。真实业务原窗口已关闭，observer先退出且服务仍ready，再服务退出，未操作用户既有窗口。实际源码diff +49/−6、JSON原生文件预览跳87行读取汇总、2174B下载已本人完成并由独立CLI确认。未验证其他操作系统、移动端、独立结构化响应/metadata嵌套实例、独立CR-only字符串、跨页面重新挂载阅读位置和剪贴板逐字节；不把共用实现覆盖冒充各实例UI验收。未发现需修后端业务或调度的证据，不修改prompt、工具权限、协议、schema、版本或发布。

原件保护46271→965be0/0：92表逐行、35文件218875B逐字节、两session22完整生产消息、项目Git、四trace、真实代码与输入/tests以及原生JSON完全保持；历批保护链亦通过。只读候选真实原exec退出0。白名单证据39成员2297977B/ZIP1794753B，12文件提交范围；07公开契约、根/月/产物索引同步，只暂存HEAD索引加本批一行，用户工作区原bytes保留。最终docs64799f/0；没有运行UI自动化或全量bun test。下一步按原授权提交、fresh fetch与普通merge、审查完整pending集合后正常hook push，并以原push退出0与独立远端/上游/HEAD零差异、index空和用户178原状态核对为交付依据；私有delivery-result记录实际结果，禁止把待推送描述为已推送。
