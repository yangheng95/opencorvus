# 编码失败的可读说明

## Recall

用户要求本人持续分批迭代直到明确停止，不用子agent、额外聊天、分支或工作树；现有成对auth.json与完整models.json、精确openai/gpt-6.1-sol不限流式请求已授权。每批先根因/影响分析和spec，实际修复、真实开发/ui桌面交互及截图本人复核、聚焦正向非UI测试、范围提交/fresh fetch普通upstream merge/完整pending审查/正常hooks与push原句柄实际退出/独立回读，再继续。禁止UI自动化、负向核心断言、合成消息、关键词猜错误、host流程gate、泄露凭据或操作用户现用窗口。

前批8a6564bcb4cfdfd18fc24fc04614d76f6b378ae5已完整交付：文本来源统一严格UTF-8防止有损修改，25项核心191断言/27项util39断言、类型/构建/实际服务字节/文档通过；GPT-6.1 Sol真实22消息20工具，首次UTF-16补丁返回TextDecodingError，模型用保留编码的标准库程序完成四输出和报告。本人六项CLI与独立20边界/六编码错误/同源错误、六稳定截图/三实际下载通过。15文件、四原件、70记忆/61下载/36份正式MessageStore完整投影及全部旧项目/Git保持。

前批22范围文件、108原始成员947634字节。fresh fetch/merge b36a2f已最新，pending 783a94仅一提交，正常push原51011/9ea22c实际0，密钥扫描0。独立原83551/6aede1实际0，远端/upstream/HEAD一致0/0、空索引、用户177状态与两个旧脏索引加上十一月/十月字节保持，ZIP与scratch/Git完整相同。前批scratch delivery-result.json为回执。run358原28720/5b0f5e实际0，24准确流全200/EOF、成对副本清理和51056退休；446页关闭二次确认。旧431无绑定清单残留且无匹配原生窗，不声称关闭。

本批线索来自本人实际看过的run358-patch-encoding-error-zh截图（复制为baseline-generic-encoding-error-zh.jpg）：用户已看到修改文件失败，但红框及折叠摘要均是“工具操作未完成”；只有展开详情才看到真实TextDecodingError/Invalid utf-8 text，无法直接了解原编码与当前文本工具不兼容。模型完整错误、输入与后续完成历史均真实保存，不改写它们。

已读07-panel失败呈现合同、2026-11-27-tool-failure-readable-summary与work-artifact-receipt-source-error的根因/方案、共享toolFailurePresentation与displayToolDetail/describeToolCall，InlineToolPart的Feedback和diagnostic阅读区，中英资源、i18n当前语言响应机制。全仓搜索确认该函数是失败标题/正文/诊断与取消的唯一来源，生产直接消费者InlineToolPart，displayToolDetail和工具描述共享间接用于卡片预览；三类具名错误与取消已有专门合同。类型化Error由真实toolFailureCauseFromUnknown保留name/message，TextDecodingError为util唯一类，Read text-file与新文本变更入口均能自然产生。序列化仅NamedError带canonical metadata，当前TextDecodingError没有encoding独立传输字段；本批不解析英文message推导编码或损坏类别。

搜索相关overlay测试路径只发现tool-path（全正向纯路径数据）、recorded-tool-comparison及tool-update-composition（既有比较数据合同）；toolFailurePresentation和相关语言键在test/script未有UI自动化匹配，不运行/新增UI测试。没有委托。版本0.1.57/schema15保持。此前非本批泛型长错误摘要有意保持中性，不能为了编码这一具名错误把所有Error都重分类。

## 根因与影响分析（实施前完成）

可观察现象：实际已保护原件的编码失败被呈现为无原因泛型摘要，需额外展开技术详情。直接触发点是规范kind=tool-execution、name=TextDecodingError进入toolFailurePresentation。该函数仅识别FileNotFoundError、FileWriteConflictError和WorkArtifactReceiptSourceError，其他具名错误落入genericFailure，原始信息只进Details。旧通用摘要修复解决长诊断挤占正文，但没有为新发现的明确文本编码类型定义面向用户的原因。

单一事实是现有规范failure.name，而非标题、英文消息或最后失败状态。当前类型只能证明当前操作的严格解码未成功，无法区分原件是有效但该操作不支持的编码，还是字节畸形；摘要必须准确覆盖这两类，不能猜具体编码、命令或修复路径。仅对tool-execution/TextDecodingError增加中英短标题和说明，所有完整原message/origin/data仍由原renderToolFailureCause保留。

影响：共享helper修改会同时进入折叠工具摘要、展开Feedback、无障碍名称与间接卡片预览；现有文件身份规则保持。语言只进入既有en-US/zh-CN单一配置面，t读取localeSeq，正常切换应同步标题与正文而保留详情开合和技术原文。其他具名错误、泛型、取消和成功均不改语义。无调度/队列/唤醒/恢复/并发或终态异常证据；若遇见立即横向审计全部生产入口与轮次，本批不碰这些机制。

HTTP/SDK/数据库/持久化/消息/模型请求/工具投影/默认Read编码/原件字节均不改，不需迁移或新后台正向测试。原22消息与15文件、70记忆/61下载及所有旧工作必须精确保留；不能向完成会话追加消息制造UI状态。无新配置、codec、备用路径、host路由或字符串匹配。风险是把其他Error误标或说明暗示可直接重编码，故仅按真实kind和name匹配，文案提示核对原始编码与完整诊断，避免承诺无损改写。

## 实施与验收方案

1. 唯一toolFailurePresentation添加textDecoding真实类型事实，按同样的具名错误分支生成“当前操作无法处理此文本编码”/英文等价标题；正文明确可能为当前操作不支持原编码或原字节无效，提示核对原始编码和详细诊断。原始技术诊断和其他分支保持，不增加消息。
2. 仅新增两语两语义键，更新07-panel具名失败合同。辅助检查overlay类型、语言键、Node正常构建、renderer与当前docs/architecture；没有UI自动化。
3. 从已正常退休run358启动独立候选开发/ui，成对预检现有凭据与完整模型目录，实际请求模型精确Sol。使用原项目原会话的真实已记录错误，不重跑工具或追加消息。本人桌面查看折叠原因、展开说明、原始完整详情、中英切换和恢复中文，截图逐张复核；再查看后续正常成功工具和交付入口。
4. 36份正式MessageStore完整投影、70记忆/61下载/全部旧原件及Git通过真实checker保持。正常退休原运行句柄、端口与成对副本，关闭自有页二次清单确认；六到八张必要稳定截图和实际证据入artifact，不编造视觉或模型验收。
5. 两个脏索引仅暂存HEAD加本批一链接，十一月和十月原字节保持；范围提交后fresh fetch普通merge，完整pending审查、正常push原句柄实际退出与独立远端/ZIP/用户177状态核对，继续下一批。

## 实施与实际验收

按方案只改唯一helper、两语资源和07-panel。真实kind/name选择专门标题和说明，不解析技术字符串、不新增传输字段或后台分支。多操作组仍按原合同概括最后操作与失败数；展开组后的具体失败行、Feedback标题及正文显示新的原因，不声称组总标题已变成编码错误。

overlay类型原12013/989346实际0，两语3485键通过；Node原67167/0f7db9实际0、70秒，main-DZ-r-DJF.js为2681037字节，真实服务完整同字节。renderer 186426一处assignment/一处global通过，docs/architecture 3e8701为354操作26组/20文档；无UI自动化或不必要后台测试。

run359候选51569/ui复用原真实22条消息，在Chrome3独立450页完成全部操作：展开四操作组，中文错误行和说明直接给出编码原因；打开详情看到原TextDecodingError、原message/origin/callID/toolName。通过正常View菜单切英文，原详情仍展开，标题、正文、无障碍名、控件和日期跟随当前语言，技术原文及模型正文保持。收起详情，恢复中文，再展开后续成功Bash六项测试原始结果，滚动到底确认原交付五入口和工具限制说明。七张候选稳定截图本人逐张查看，英文菜单未关闭的一张额外过程图不纳入正式布局证据。前批真实基线原图另存原字节。

首次createBrowserTab指定visibility能力未提供，检查清单没有创建页后改为默认可见；第二次赋值未声明变量在页面已创建后报错，按已返回450身份绑定而没有再建重复页。没有要求用户前置或操作用户现用窗口。自有450页正常关闭、二次清单确认；旧无绑定431条目仍是前批已记录限制。

原c7fe20实际0：完整真实HTTP消息与冻结22条精确相同，实际错误身份一致、新业务消息0；成对凭据/模型目录分别预检可用/投影/准确Sol流式。没有重新执行原工具或增加业务模型请求。正式MessageStore 36份完整投影原da31ec实际0；原保护检查30183/10b930实际0，70记忆/61下载、15新任务文件及全部旧项目/Git保持。

run359原16027/3839c0实际0正常退休，两个准确Sol预检请求全200/EOF、readers全部收敛、成对目录清理，51569端口退休。辅助类型/语言/构建没有替代七张实际视觉复核。本批没有新增业务任务交付、版本发布、编码探测或工具自动重试。

后续交付以scope、pending-review、正常push原句柄实际退出及独立delivery-result.json为准；要求HEAD/upstream/remote一致0/0、空索引、用户177状态及原十月/十一月字节保持，原证据ZIP逐成员与scratch/Git完整相同。完成后继续下一批。
