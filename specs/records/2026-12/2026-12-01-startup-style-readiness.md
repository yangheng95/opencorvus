# 启动布局就绪与失败恢复调查

## Recall

用户要求本人持续按批次实际调查/修复/真实桌面截图复核/聚焦正向测试和必要精确openai/gpt-6.1-sol流式端到端验收，直至明确停止；禁止子agent、额外Codex聊天、分支/工作树、UI自动化、否定核心测试、源码摘要门槛、凭据泄露和未授权用户窗口操作。现有成对auth.json与完整models.json不限模型请求已明确授权。复杂改动先完成根因/影响分析并落spec，再实施；范围提交、fresh fetch普通merge、完整待推送集合审查、正常hooks/push原句柄实际退出和独立回读后下一批。

最新完整交付3bdab2dd28a430c989095a54db679d0f28a5a743，CSV/TSV附件原文/表格切换、位置行精确排序与原件下载；修复换行折叠和Show失效访问器。19Git对象路径（rename显示18文件）、77原证据成员4669948原字节、28原图中15范围资格图；20正向纯数据测试40断言、类型、Node61秒、renderer/docs354操作26组/20架构通过。正常push原8867/04aaba实际0、fresh fetch普通merge310487实际0、仅本批一提交；独立交付原28692/a806ac实际0确认remote/upstream/HEAD同值0/0、空索引、原177用户状态与三索引/OctNov原字节。无版本/schema/Release/tag/PR变更。

保护基线43完整生产MessageStore投影及既有空会话、88记忆、75原生下载、所有旧原件/Git/72规范资源与三参考PDF。当前最新TSV项目prj_hdK4AKEMehXUFYpe9c1T/ses_h7nZqx2DtbND9hFbRNqq，Git b653255ca803b2e553ca2e1d1c930ede63167029，八完整文件/两记忆/16自然消息已冻结；旧任务只读，不追加消息。前批scratch opencorvus-iteration-20261201-tsv-delivery-reading的verify-protected.py和verify-messages.ts是完整保护链，必须沿用。0.1.57/schema15/Bun1.4.3/Node25.7/OfficeCLI1.0.158。

run370/371/372/373四原执行13398/84338/81933/36626实际0，24准确Sol流式全EOF/settled且成对凭据清理；自有498/502/506/510和对应四端口退休，旧无绑定431未触碰。run374尝试在373未退休时被原worker22行guard拒绝，5988f7实际1、0请求，在34行凭据复制前停止；不重写其失败事实。现run375原4478/pid18356/source373启动中；产品没有修改。

## 已证现象、已读资料和待证根因

前批run373首次冷页白屏，原console明确Layout token px:--ui-runtime-environment-anchor-shift resolved to invalid width:0。失败后只读计算样式ui-scale1但design-language根token为空；同资产一次reload后根token为28px+6px，probe240，真实页面恢复，后两次同服务工作区导航正常。失败图/console/计算样式/reload对照在前批raw-evidence完整保留；刷新正常不能当修复。

已读layout-tokens全实现、TaskDirBar ProjectRuntimeStatusPanel memo、main入口/firstPaintedFrame、HTML静态启动控制器/全部stylesheet声明、Vite6.4.5配置/构建HTML及07-panel启动合同。全仓token调用仅main/pane/TaskDirBar；当前设计根token仅design-language.css。正式OverlayUI同步冻结全部Blob并校验引用，HTTP两个CSS均200/text-css，读取完整原字节；不存在异步填充资源表的窗口。失败时具体CSS网络/应用时序仍未知，不能归因为缓存、浏览器或缩略错误名。

main在await startup.ready后先replaceChildren移除唯一静态启动界面，再render OverlayRoot；状态面板memo同步测量CSS token。startup.ready目前只表示宿主runtime ready，静态错误监听仍绑定已捕获的旧节点；若render抛异常，原启动surface已离开document，因此即使failFrontend更新原节点也不可见。此为白屏反馈控制流的确定缺陷；CSS缺失的具体触发还须冷页实际证据与资源加载调查，不能把恢复原surface误称为已经修复CSS。

已查看HTML当前标准样式/脚本交互、Vite6异步CSS加载合同，作为平台边界资料。精确来源： https://html.spec.whatwg.org/multipage/semantics.html#interactions-of-styling-and-scripting 及 https://v6.vite.dev/guide/features#css-code-splitting 。文档不能替代实际本次网络根因。native-menu独立入口只在宿主模型事件后渲染CommandMenuSurface，不使用layout-tokens，仍需评估共享样式就绪的影响，不能凭名字排除。

下一步新冷端口375、首个自有Chrome页面实际复现；同时保存实际服务构建完整字节身份及首屏/console/样式事实。补齐定义/调用点/公共合同/数据/配置/测试/文档/交付和风险后才能修改；当前尚无最终实施方案。不得加零值后备、任意延时、重载循环或合成提示，不降低正尺寸校验。若宿主错误反馈需要修改，应继续现有唯一启动生命周期，不建第二启动状态面。UI验证只有实际原生交互/截图本人查看；不得新增/运行启动DOM、渲染、快照或源码文案测试。非UI改动另有聚焦正向输出/错误合同。调度共享机制当前无异常，发现即横向审计。

## 冷页对照与确定缺陷的范围

run375原4478/pid18356、50879/ui，成对凭据/完整模型目录/实际Sol流式三预检通过。新自有Chrome514首次打开正常，run375-cold-first-desktop-zh.jpg本人已查看；根token正确为28+6，main与共享JS/两个CSS全部实际服务完整字节等于当前Node构建，1322a0实际0。不得把一次成功当作此前错误已修复。只读browser facade的link.sheet在正常页面也报告false，因此该字段不用于判断真实stylesheet加载状态；计算样式的前后差值与native页面仍是实际可观察事实。

本批先收敛已证的“初始挂载失败导致空白且无法使用原Retry”的所有权缺陷，保留原CSS缺失网络触发未知，不能添加猜测性等待或尺寸后备。为得到相同真实Layout token0异常的可审查手工复现，允许仅临时空化本人刚构建、Git未跟踪的那个共享CSS输出；先完整备份，启动既有正式开发服务使其同步冻结该空依赖，随即恢复工作区原CSS全部字节。这个单次手工故障操作只改变自有运行产物，保留同一真实JS/HTTP/渲染路径，页面交互和截图均本人执行；不新增或运行UI测试/DOM断言/浏览器fixture/截图比较脚本。它只能证明已知样式缺失时的失败合同，不能用来猜测run373为何缺失。

先用原代码实际复现白屏及原异常，读清Solid render/createRoot/insert的当前生命周期，再补齐实现方案：确保初始渲染失败时能释放本次owner、恢复同一真实静态启动节点并自然抛原错误，由现有唯一启动监听显示精确诊断与原Retry；正常挂载后才移交错误所有权。所有挂载入口/清理调用点/配置/持久化/文档/交付风险在修改前继续核对。完整正常样式和同一故障依赖分别重跑真实页面；恢复故障依赖后用原Retry实测正常启动。不得把局部反馈修复宣称为已经找到或修复原CSS网络触发。

## 完整根因、影响与实施方案（产品修改前）

原0c1bee实际0确认仅本人未跟踪构建CSS临时空化，正式run376已冻结该0字节资源，而工作区144112原字节在浏览器操作前全部恢复。自有518首次打开，run376-mount-failure-blank-baseline.jpg本人实际看到白屏，console原异常及栈与373一致；原静态surface/status均已离开document，原生树只剩空WebArea。这里诱发的是已知缺依赖条件，原373网络原因仍未知。375原4478/ea09b9实际0，376原55535/650d2d实际0，各两准确Sol请求，两个自有页面514/518均二次确认关闭。

定义/控制流：Solid当前安装web.js193的render先createRoot，再求code()/insert，只有全部成功才返回dispose；createRoot只恢复上下文，不自动清理失败root。因此简单在render外catch恢复节点，会保留无法取得disposer的部分owner。main唯一根挂载点、已有公共createRoot/insert primitive、现有模块disposers/runModuleTeardown、pagehide/HMR和init.teardownApp全部已读。全仓layoutToken调用仅main/pane/TaskDirBar，不降低其正尺寸合同。初始render先移除静态surface，创建面板memo时读空CSS并抛错，render不返回disposer，startup.mounted未执行、原监听仍在，却只能更新已脱离文档的旧节点；这解释同一异常为何没有原有诊断和Retry。旧路径只覆盖模块初始化前或正常异步运行时失败，没有保证失败挂载的owner清理与可见surface归属。

唯一实现：移除main此处render导入，使用它本身所使用的公共createRoot/insert；在进入OverlayRoot前把本次root清理登记到现有唯一disposers，成功释放时同样清空host，保持原render的正常卸载合同。挂载前捕获原静态surface并验证存在；初始存储/清空host/根构建放同一try中。失败先沿既有runModuleTeardown停止模块监听与本次owner；次级清理异常单独console记录，原始挂载异常身份和诊断继续自然抛出；恢复原节点再抛原错，原HTML唯一启动监听显示原错误及原Retry。成功后才startup.mounted移交错误所有权，后续firstPaintedFrame/showOverlayWindow/initApp顺序保持。不得新建错误屏、ErrorBoundary后备、影子启动状态或新重载机制，不让部分工作区在启动错误背后继续运行。

公共合同与影响：只改Web UI主模块初始根挂载/失败清理及07-panel启动契约；native-menu有独立宿主事件/根挂载，无这次静态surface移交，不改。现有模块正常卸载/HMR/pagehide仍使用同一disposers，无平行清理。没有API/路由/SDK/数据/schema/迁移/配置/LLM/prompt/调度/依赖/版本变化。所有旧业务项目和凭据目录保持，禁止将手工缺CSS条件当成模型或调度错误。初始错误在目录/locale catalog加载前发生，保留现有HTML en-US启动文案和原技术诊断；正常catalog就绪后既有当前语言负责完整页面，不增加另一翻译源。

风险与验证：root登记必须先于首个组件执行，否则失败仍泄漏；清理不能覆盖原错误；成功卸载仍清空同一host。纯UI生命周期变更不新增/运行UI自动化，types/build/renderer/docs只能作为局部检查。必须用新真实候选+同一手工缺CSS条件看到原精确异常/可见Retry，人工截图复核；补回正式资源后在同端口恢复自有服务，实际点击原Retry进入正常工作区，再打开既有正式TSV原文/表格验证交付入口及当前语言/历史数据保护。若该异常或恢复任一步无真实截图，不宣称达成。已知CSS缺失的根网络时序单独保持开放，不以本次反馈修复结案。

## 候选视觉与恢复任务

候选仅main24增7删和架构5行。types原80898/0d66c2、Node原86032/e1a2a0实际0、69秒、main-BOrl3OsP.js2689745，renderer140edc/docs354操作26组/20架构e94a5c实际0。run377原58030/pid18272/60306的同一真实缺CSS条件已显示原OpenCorvus启动错误、精确Layout token0诊断及原Retry，run377-restored-startup-error-en.jpg本人实际查看，Tab可聚焦按钮；浏览器console仅原异常，保留原栈。工作区原CSS先恢复144112全部字节；377服务仍持有冻结0字节依赖，真实JS完整等于候选构建612051实际0。

377原58030/e0521c实际0退休后，以恢复后的完整构建在同一60306启动run378原99969/pid25328/source377；实际main/共享JS/两CSS全部完整相同，d05983实际0。本人未导航或额外reload，直接点击原失败页Retry，原URL进入正常工作区；最初workspace截图仍含消息渲染占位，不作完整通过图。随后实际打开既有正式TSV原件，原文默认、切表格64/64及双备注/跨行/长序号可见，run378-retry-delimited-delivery-restored-zh.jpg本人查看，再Home+Enter回原文查找/跳行。

恢复后的真实Sol验收使用独立“启动恢复读取 验收项目”，Git067310d7d884c79096cc64df2e4f8a0d0211d7eb，两原始文件已完整备份：README和543字节交接 #1 [源]+%20.json。本人通过真实页面提交只读任务，模型须完整Read后按四原记录计算8.30/-2.00/0.00/11.00及净额17.30，完整原长reference9007199254740993/Unicode末备注/文件身份和原序都须返回。宿主独立Decimal逐值核对最终完整JSON，并核对全部输入字节/Git/自然消息/真实工具输出与准确流式请求；不以“已完成”自述或关键词为证。不修改既有冻结会话，不API注入提示。当前尚未发送任务。

## 最终真实任务、保护与范围

只读恢复任务prj_hKdMdXivemXdwFTjwBXz/ses_huOPD4OPdsLh7IY9gRFu通过522页实际输入并发送唯一自然用户提示，4自然消息、两完成Read（README.md与真实交接原件）及final stop。run378-readback-complete-json-zh.jpg本人实际查看完整原序四行与17.30、长reference/末项Unicode/原文件名。独立完整对象+Decimal检查735570实际0，原README740及JSON543全部字节/Git067310d7d884c79096cc64df2e4f8a0d0211d7eb/空索引保持。首次checker64fb0d假定目录仅两文件而失败：实际正常Project bootstrap会依engine/git-project-metadata.ts和project/instance.ts产生规范.gitattributes150/.gitignore16及内部.opencorvus缓存；完整原输入与输出均已通过，非模型违规或产品缺陷。修正同一checker的项目元数据合同，保留全部原输出/输入精确检查并冻结四公共文件，宿主内部缓存按既有保护合同排除，重跑原目标735570实际0。未修改模型消息或产物迁就checker。

全部最终保护原34170/d6adcb实际0：44完整正式MessageStore投影及原空会话、90记忆、75原生下载与所有旧原件/Git保持。375/376/377/378原4478/55535/58030/99969分别ea09b9/650d2d/e0521c/9dbaa4实际0，共12准确Sol流式请求全HTTP200/EOF/settled、成对凭据清理passed。三个自有页514/518/522二次确认关闭，50879/61421/60306退休，旧无绑定431未触碰。本人生成的共享CSS当前144112完整原字节同时等于两份备份，没有残留空构建文件。

7张原图中4张为候选资格图；原白屏是失败基线，正常冷页是对照，重试后短暂消息占位图明确不作完整通过证据。修复的是已证初始挂载失败时丢失启动界面/根清理和Retry的控制流；不宣称已找到373为何未获得CSS的网络触发。预catalog错误仍使用原en-US静态文案，恢复后中文完整页面已验证；启动文案跟随当前界面语言是下一批明确待处理项，不能宣称本批已完成该专项。无UI自动化/全量bun test/新分支工作树或版本/schema/发布变更。提交/上游合并/push和独立交付回读待最后完成。
