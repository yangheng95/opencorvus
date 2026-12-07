# Provider 响应前错误事实保留

## Recall

用户要求本人持续按批次迭代，直到明确停止，不用子agent、新chat/branch/worktree。精确openai/gpt-6.1-sol现有成对auth及完整models目录已授权，必要请求不设次数上限，全部流式。先完整根因/影响/方案再实施；真实桌面交互和原截图本人复核，禁止新增、运行UI自动化/DOM/源码文案/组件/快照/几何断言。非UI必须聚焦正向测试；自有范围提交、fresh fetch/普通upstream merge、整个pending审查、正常push原join0及独立真实远端，不发布/tag/Release/PR。保留171用户删除、五原脏索引、三个原未跟踪目录和另一个release规格的并行用户改动。

前批字体已提交6ec9f8c93ea7c49f96795e252a7cbfbbf41d0a0b（9文件104新增2删除），正常push原66266→ff3c0f/0，独立ed878c确认HEAD/upstream/真实ls-remote一致、0/0、index空。33本人原图、四全源码publication、五真实下载/完整程序checker、1245完整消息/全部原行文件与Git保护；17精确Sol中16HTTP200 EOF和1响应前fetch_failed原因未知，13logical done。当前82cd并行0.1.62版本准备已上游，所有生产src/依赖与已手工验收字体消费者不变；SDK55202→32173c、Node47017→dea2dd、完整types74529→7375e8均0。所有旧source/UI/observer已正常退出、成对副本退休且各仅冻结一次；111/113/114/115已关闭，其他14/18/20/26/29/33/38/66/77/112不操作。不得重新打开、初始化或冻结任何旧来源。

本批scratch C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261207-fetch-failure-facts。恢复先读Recall、当前进程/原join、未完成事项和验证命令，不能重复创建已有运行或覆盖失败回执。

## 修改前根因、影响与搜索

可观察现象：前批已冻结审计第一请求只有boundary/provider-source-reader、state/fetch_failed、status null，没有任何捕获异常事实，因此只能如实记录原因未知。首轮失败并未证明任何调度、队列或终态异常；之后16完整EOF、全部13logical done及正常退出已经有持久证据。旧来源不能重开追补，更不能把最后状态当网络原因。

真实本机直接复现96bc0b/0：新自有loopback Bun server随机端口正常listen、await stop后，真实原生fetch同一URL。调用者得到TypeError、own code ECONNREFUSED，但现RealProviderAudit观察仍仅fetch_failed；完整前态保存在before-fix-socket-reproduction.json。不是mock或模型自述，不向真实Provider注入错误。

直接触发与数据根因：real-provider-audit.ts唯一nativeFetch catch327..333在错误对象仍可用时只写state并publish，随后原样throw；错误对象事实没有进入唯一requests数组，所以后续私有快照/原生plugin/各checker永远无法恢复。响应后路径反而已由stream-activity.ts streamErrorFacts提取固定内建type及显式协议code，在真正read/on_chunk/enqueue结清时保存。旧Reader identity/Trace/红acted Error message链的实现处理不同边界，fetch失败发生在Response取得及observer注册前；增加response observer或查UI正文不能补此丢失。原先没有对真实响应前socket失败的正向契约。

全仓定义/调用：streamErrorFacts与codes仅在stream-activity.ts定义并在settlementTrackedReadableStream调用一次；ReadableStreamErrorFacts唯一公共type被provider-response-observation、Provider.settleResponse和RealProviderAudit使用，除此无运行期origin分派。RealProviderAudit共通所有验收脚本（automation/mission/runtime/task-control/continuous-goal/compaction/interactive/native plugin及delivery/read-agent），构造入参不变、requests仍唯一事实来源；各消费者只投影当前状态/已有身份，无需迁移。现有real-provider-audit.test.ts是实际HTTP/流/凭据投影纯后端测试，无DOM、组件、截图或UI文案测试；没有检索到应删除的UI自动化。已读inspect-benchmark、06-provider current契约、shared response observation、Provider物理capacity/reader结清和两stream activity测试，git历史bcc14ace8/f8b6160ff/179b71816/edddf660d。

根因范围是验收工具的可观测性缺口，不是已证明的Provider网络故障修复。生产重试/调度、Task/Mission/Session occurrence、取消/恢复、消息/数据库/迁移/权限与UI布局不变，以上不适用。若新运行发现终态或并发异常立即按全入口共享机制横审。旧失败底层原因仍未知；安全投影只保留已声明内建类别与自有data descriptor的允许协议码，不保存任意message/name/stack/cause/URL/headers/credential，未知保留unknown，不宣称取得完整网络根因。

## 实施方案与验收指标

1. 从已存在streamErrorFacts抽出同文件唯一公开transportErrorFacts(error)及TransportErrorFacts type，保留相同允许code、内建类别和安全descriptor读取/异常保护；ReadableStreamErrorFacts在此type上增加原origin。现有read/on_chunk/enqueue终态对象形状保持。不是第二错误分类器，不扩大协议码/用户配置、不引入host行为gate或fallback。
2. RealProviderAudit的fetch_failed同一观察增加可选fetchError:TransportErrorFacts，先取得事实再同一publish、原throw对象保持。原state/status/Response/body/identity/EOF和实际streaming请求均原路径。原生plugin与其他checker自动消费同一数组，无平行日志。
3. 正向检查实际已关随机端口的原生fetch，断言当前错误type/code与audit和实际publisher落盘事实一致；callback抛错仍返回原物理错误。共享投影用明确Error/TypeError/unknown/允许code的数据输出合同和恶意getter/opaque值的unknown合同，保留原流read/on_chunk/enqueue真实错误及EOF契约。优先现run-tests选择相关文件，不跑全量；完整后端types/docs按变化执行。
4. 新正常recovered开发/ui来源，使用当前正式candidate-ui-v2，先逐HTTP全bytes资格；成对授权复制完整auth/models后分别验证usable/provider、projected精确model及真实stream预检。本人真实桌面Send一个有先验完整业务oracle的独立文件任务，查看实际工具调用与结果、真实artifact/下载及原截图；不向Provider造故障、不合成消息、不把本地协议HTTP当模型成功。此批无UI改动，桌面任务用于实际运行路径验收，不能声称它证明旧网络错误原因。
5. 全部原物理reader及logical事实结清，正常stop/原join0、成对副本退休；新来源只冻一次，旧1245全事实只读保护。安全归档、更新三索引及docs、范围提交、普通merge/push及独立远端后继续下一批。未达指标须逐项记录，禁止只写验收记录收尾。

## 当前状态

根因和方案已完成并先落盘；尚未修改产品代码。聚焦命令计划：bun run script/run-tests.ts test/real-provider-audit.test.ts test/stream-activity-abort.test.ts test/provider-response-observation.test.ts；bun run typecheck（后端package）；根bun run docs:check。所有请求次数null；真实任务内容和预注册oracle在新scratch，不包含凭据。


## 实施与聚焦验证

按上述唯一方案抽出同文件TransportErrorFacts/transportErrorFacts，原native read终态在相同位置增加原origin，输出shape保持；RealProviderAudit在唯一fetch catch原requests entry增加可选fetchError并同一publish，仍原样throw。没有扩大错误枚举、读任意message/cause、改变流/重试/任务状态或新增消息。新增纯正向后端合同包含真实已关随机端口fetch、实际publisher落盘和callback失败时原native TypeError/ECONNREFUSED返回；同一投影对允许code、unknown/getter/opaque对象均给明确输出。9ba4fc聚焦原checker实际0：29+5+11共45 pass、116+13+33共162断言。后端完整types原61440→c7b981/0，初始docs0。

2d66f7/0再实际复现原native socket，捕获TypeError/ECONNREFUSED与同request.fetchError完全一致，原前态96bc0b明确只有state，未伪造旧失败的原因。新原runtime78421/P8524正常53100/ui，完整成对目录预检usable/projected/exact Sol streaming通过；f5262c全HTTP资源资格0，主任务ses_hEn5qNWTKNjn55F4DBfP/prj_hPnRFZcmIyHYcYjUD574通过116真实Send。固定业务oracle先于模型执行：12原始CSV记录，运营1280.24、研发88.80、零额0.00，每户4记录，negative各1、zero各1/0/2、description实际行数5/4/4。task01为真实刚Send时原图（正文尚在Rendering过渡），不当成业务完成图。模型工具仍在执行；发表全文、真实下载和完整业务输出尚待验证。


## 真实任务、桌面和退出事实

再补一项原native fetch已取消请求的正向合同，返回对象必须是调用者原DOMException，审计同entry为fetch_failed/fetchError DOMException；bcaada最终原checker0，共46 pass/164断言。未改变产品实现，此后不无目标扩大或重复测试。新runtime现53100/ui实际0.1.62，f5262c全部446资源32374561 bytes与正式Node输出逐HTTP/full bytes一致。预检和主任务共14精确Sol streaming全部HTTP200 EOF，12 durable logical done，没有物理fetch失败或logical retry；这不能证明旧失败底层原因，只证明新增投影不影响真实成功路径。

本人116原task01真实Send、02实际Read/Modify/Run记录；03完整三账户Table、04研发筛选1/3、05 zero_rows数值升序并实际Reset、06原完整Code、07/08 Find/Next分别定位import与第50行真实localcontext、09真实Idle完成页，9原图均本人看。实际筛选状态同时下载Current results111 bytes和原始完整CSV180 bytes，另下载完整summarize.py2877 bytes；不是自行构造替代下载，原Downloads文件保留。116已关闭，其余十页未动，English/System偏好未改，无需刷新/置前用户窗口；没有运行UI自动化或DOM/几何断言。

f45640生产canonicalizer核对真实publish工具输入、Message/Part/toolPartID与GET记录归属，全payload相同。两真实publication：art_g0Vd4uCUS00mjeraAevN/code@1及art_g0Vd4uEe900gFJ0Boim9/table@1。725b38生产导出函数对3实际下载全bytes一致；88366f独立正向业务checker核对原input371 bytes保持、code全文对实际文件、Table全三行六字段与固定oracle相同，真实project及native下载脚本分别重新运行得到全部三账户结果，project Git HEAD/index保持。模型叙述的额外金额/CRLF测试不单独当本批接受结论，实际checker上述明确对象与输出才是证据。

observer原92502→cadc86/0，随后health200，source原78421→cba15f/0正常stop；成对副本退休且原auth/models全bytes保持，14reader全部结清、logical12done。cec94a仅冻一次生产MessageStore pre2/main12共14完整消息，07f471仅冻一次92表/93文件32583515 bytes/2 Git项目/4原trace。旧1245加新14全来源只读保护继续执行；不重开或重冻任何来源。

原保护69940→193735实际0：旧1245+新14共1259完整唯一消息、全部原SQLite行/原文件bytes/实际Git和4trace保持，3实际下载原件与副本保持。旧源全部只读核对，没有重开、重冻或生成替代消息。当前变更范围10文件：共享安全投影、原audit catch、正向后端合同、当前benchmark契约、本记录与artifact README/ZIP及三索引本批追加；初次/最终docs均0。后续归档保留当前实际事实，commit/push未来回执独立留scratch，不伪称已归档未发生交付。
