# 授权记录断线状态说明

## Recall

用户要求本人持续逐批调查UI/UX、功能和缺陷至明确停止，不使用子agent、新聊天、额外分支或工作树；先分析影响并落spec，再依据真实证据修改，保持用户可见GUI（Graphical User Interface，图形用户界面），真实页面交互/原始截图人工复核、聚焦正向核对、授权准确GPT-6.1 Sol流式验收、范围提交、普通上游合并和正常推送后继续。现有auth.json和完整models.json成对使用的授权继续有效，请求不限；秘密值不进入日志/spec/提交。保留所有无关改动，冻结源永久只读。

起点250ad7f2ef79b8e796eaa7a085e050a255e56dd8已正常推送，上游0/0、index空、179状态行（171既有删除、五个共享索引、三untracked）保持。上一批修复真实单条计数，12准确Sol HTTP200/EOF、8逻辑done、12完整消息/两源正常退役且只读保全，接历史为2149链。当前重复验证只核对未变源的事实，不重开/恢复/再次冻结。本批基线使用前批原断线截图09/10的同一未修改路径，明确不宣称新基线运行。

## 现象、根因、影响与全仓搜索

前批独立可见Chrome的真实正常退役后，英文/中文授权记录展开区域只剩项目路径和禁用刷新，历史/计数消失，页面底部有全局后端不可达提示。现行PermissionsPanel recordsScope只有directory非空且appStore.connected时成立，currentRecordRead要求同一scope；这道保护正确地防止连接失效后的错误范围读取。视图的loading/error/history都依赖currentRecordRead，断线没有对应局部说明，用户无法在记录区域分辨连接要求和空数据。这是状态说明缺失，不能当权限丢失、数据损坏或调度/恢复异常。

已读前批Recall及交付回执、PermissionsPanel完整记录控制流与渲染、Feedback、两目录、07-panel，搜索recordsScope/currentRecordRead和两目录的断线文案。唯一产品入口是Settings通用页的PermissionsSettingsGroup；同语义ChannelsPanel配置/目录、MissionSkillPanel范围已在断线时使用本地化Feedback，复用现有primitive即可。原Message读取阶段文案仍未真实复现，本批不改。server-runtime读取确认启动恢复包含进程/工作区/交付收敛，不为局部反馈验收另建生产重启路径。也查阅Chrome官方Network offline说明（https://developer.chrome.com/docs/devtools/network/reference/），本批采用正常退役自有隔离源产生真实断连，不加网络注入器或伪响应。

旧路径已覆盖加载、刷新失败及成功读取保留，但scope无效时这些分支全部不可见，所以只有全局提示，缺少该项目记录区域的连接要求。修改前排除产品文件既有用户差异并私有保存原bytes。接口、调用约定、账本/消息数据、schema/迁移、模型prompt/工具流、队列/Task/Mission恢复均无变更；没有删除死代码或新增双源/兼容层。风险限于初始连接未建立时也会显示提示，因此使用中性的“连接后查看”，不假设已经连过、不宣称记录已删除或不存在。

## 实施方案与实际验收

在已有项目且记录disclosure展开时，用已有recordsScope()无效条件显示一个info Feedback，英文和中文各一个对应目录key，说明连接OpenCorvus后可查看当前项目已保存批准及操作记录。目录路径与禁用刷新、现有安全范围/加载/错误/读取动作完全沿用；不增加信号、缓存、零计数或备用读取。无项目的既有项目选择提示仍由外层目录条件负责。Feedback自带role=status、polite live region，说明与当前界面语言一致。07补充这一现行视图状态合同。

候选先Windows Node正式构建并确认原exit0，再成对绑定原始凭据与完整模型目录，分别验证usable/projected/实际准确Sol stream；新隔离数据库/项目，在独立可见Chrome通过项目server /ui/访问，不单起Vite。本人原生Send只读README→git status --short --branch任务，原生仅本次允许，核对真实Tool输出、Git实际状态、单次授权成功链及最终Idle/stop；原文件/HEAD/index保持。在线双语显示真实单条成功记录和原命令过程，再正常observer原0→health200→source原0并清退两副本、核对原authority全文保持。保留已加载的双语页面，真实断线后截图人工查看项目路径、连接要求反馈和可访问性状态。不存在的空记录不得当断线解释。两源对照只引用旧基线，新候选正常退役后一次完整消息/SQL/文件/Git/trace保全，旧源永久只读。

本批不运行或新增UI自动化测试、DOM/源码文案断言、渲染/快照/截图基线或像素差异。目录结构/占位符、类型和文档检查只是静态校验。业务正向checker沿真实输出和持久化核对，不冒充UI验收。180秒真实无活动超时依据Provider读取/原进程，不用进程年龄机械超时。未覆盖的在线重新连接、原Message读取错误/重试、Task/Mission或调度恢复明确保留为未验证，不宣称通过。

## 交付边界

产品仅PermissionsPanel和en-US/zh-CN目录，07合同、此规格/公开原始截图证据及三索引同步更新；无版本、Release、tag或PR。提交仅本批文件和三索引自己的追加，用户五索引当前bytes与171删除/三untracked保持。完成当前package.json文档检查、公开白名单秘密扫描/全bytes回读、范围提交、fresh fetch普通merge、全部待推送集合审查、正常hook push原0和独立远端核对，然后继续下一批。

## 实施与实际结果

已实施一个复用recordsScope的info Feedback及中英文目录key；全仓调用搜索确认GeneralPanel是唯一入口，无其他数据或授权路径变更。Windows Node正式构建原session11281/8948d6退出0；类型检查59059/73dfae、目录结构与占位符检查c154de均0。准确Sol流式预检usable/projected，实际项目server49744的446个构建资源完整bytes对应32422618B（2360c9/0）。两独立可见Chrome窗口241809476/241809481只承载自有页面，不操作用户原窗口。

本人原生Send原请求msg_6c7f35dd-fe9d-4c53-8e38-65d70a2378d5，Work ses_hPgnWZ8bJFyboASi1FR4 / prj_hSkfDn7smWszmNHbCu2N；先完整read README，再一次Bash git status --short --branch，原生Allow Once。真实stdout为## master及换行，exit0；原项目文件、HEAD、index、状态保持。账本per_h5UlGcDIoRnPRrfI5JFd/call_b170eeb8e3ca43d2b3cf07151d5d911e实际包含requested→allowed_once→execution_started→execution_succeeded→stale，http.permission/allow_once；最终助手msg_g0VdBrXZ100mH6Hcb6EX为stop，接受原请求，Session idle。正向checker及实际API捕获49fc3b/0。

原始截图01—08实际呈现准备、授权、成功原命令、最终输出和双语过程；05正文已完成但尚在收敛，06才是已结束视图，不以05冒充终态。正常observer64115/a9a381退出0→健康200→source15369/81a6f9退出0，6准确Sol物理流均HTTP200/EOF，4逻辑done；成对副本清退、原始auth/models完整bytes保持。首次英文截图09恰为旧连接状态过渡（仍显示最近成功数据、恢复实时提示），不是最终断线；中文10、英文11真实进入不可达后出现本地化信息条，路径及禁用刷新可见、留白与正文清晰。本人逐张人工复核共11新JPEG及2原基线JPEG，无UI自动化测试或像素断言。

正常结束后一次canonical消息及一次完整源冻结958546/0；5d7d25/0只读核对92表完整schema/rows、122文件319094B及全部目录、2个Git仓库、4trace、6完整消息保持，Work完整消息与实际API相同。前批源只读核对a795ed/0证明当前12完整消息不变，引用其已验证历史前缀2149；本批新6接链2155，不宣称递归重开所有历史源。公开产物采用白名单，排除秘密、模型目录、数据库、完整消息/SSE/Provider原审计及用户工作文件。

本批目标已从真实页面达成；在线重新连接、原Message读取失败/重试和Task/Mission恢复未验证且未修改。正常服务停止触发既有连接保护，不构成调度或持久化异常。后续按批继续调查其他真实问题。
