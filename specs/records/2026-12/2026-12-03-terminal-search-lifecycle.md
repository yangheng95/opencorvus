# 终端初次查找与原生重排生命周期调查

## Recall

- 用户要求本人持续分批调查/根因影响方案先落盘/有证据修复/真实桌面截图人工复核/聚焦正向检查/范围提交/最新上游普通merge及正常push，直到明确停止。不使用子agent/新聊天/额外branch/worktree，配对现有凭据与完整模型目录、精确openai/gpt-6.1-sol流式不限请求已授权。禁止UI自动化测试及凭据内容进入证据。
- 上批51d49c7487d919aa8361a81f2d7e0f092ceda4f1已正常push原79015→5c28a1/0，独立原72224→9b75d4/0，HEAD/upstream/实际远端一致0/0、暂存空，原178状态和五个共享索引用户字节保留。外部release2cbdb10b8在此前已独立发布，本批不操作发布进程/窗口或改其记录。
- 本批只处理上批明确保留的初次输入/原生重排与可见位置/选择不一致现象，不以Enter/Shift+Enter通过认定该路径根治。复用已冻结receipt-terminal-search实际120行入库任务；12次精确Sol流式HTTP200/EOF、10逻辑完成、92表/36文件229160B/2会话12完整消息，原82309/94135/99449均join0。原任务/消息/数据文件和trace不再重开追加；安全链入口为receipt-terminal-search/verify-originals.py。
- 已重读上批Recall/未结项、TerminalArtifact、SearchField、theme.observeAppliedTheme、唯一InteractiveArtifactPart入口、FitAddon实际fit/proposeDimensions、SearchAddon实际_updateMatches/SelectResult/SearchEngine及SearchResultTracker、xterm CoreBrowserTerminal resize、全仓clearSelection/selectionchange和QuotationSelection。主题观察只监听根data-theme，不能把任意DOM变化都归为主题重刷；Quotation只在选择“引用”时removeAllRanges，当前没有触发证据。
- 原生SearchAddon0.16.0在onWriteParsed/onResize后200ms重算，清cachedSearchTerm再findPrevious(...,noScroll:true)；_selectResult以原生select及viewport判断定位，noScroll分支保留视口。FitAddon只有行列实际变化才resize。该代码解释一种可能的最后匹配/原视口组合，但尚无实际事件顺序证明，不先认定根因，也不无分析补setTimeout或复制搜索引擎。
- 继续computer-use与benchmark-debug-template技能；真实Node构建+开发服务/ui、native AX/键鼠、截图人工复核。没有UI自动化断言、DOM测试、源码文案测试或像素比较。纯观测回调不改变查询、源数据或调度，不作为视觉结论。

## 调查和证据计划（产品修复尚未开始）

1. 新无凭据历史基线展示上批实际产物art_g0Vcg7ahc00cJU2Fiyul和原会话ses_h7JfJ18samFOOOD7heSd，使用上批冻结candidate-ui。本人在正常/展开分别输入FAIL，观察稳定后高亮位置/原生计数与复制，再显式Enter比较；截图和实际剪贴板分别落盘，不把查询非空当成原生选区存在，也不把首帧当稳定结果。
2. 若需要事件因果，使用仓外Vite pre-transform仅给同一当前TerminalArtifact增加console观测，独立diagnostic-ui，生产源码/已交付bundle不修改。记录真实onValueChange前后、native onResize/onWriteParsed/onSelectionChange/onScroll、同一结果回调及Fit前后，包含时间、query、公开行列/viewport/selection位置/选区长度。只订阅真实事件，不发搜索、不改变定时、不自动交互/断言、不读额外用户内容；日志仅在本隔离合成页面，最终产品不保留诊断代码或配置。
3. 新diagnostic服务仍沿正式历史开发运行器，只有DB副本和只读原项目，没有复制凭据/用户目录且RealProviderAudit上限0。与基线相同真实动作，由本人读实际事件顺序和截图，区分输入方式/异步写入/resize/选择清除/主题，排除仅工具剪贴板时序；不从一次空值或最后错误名猜原因。
4. 证据充足后补齐现象、直接触发、真实数据控制根因、旧路径为何未根治、全部调用/公共合同/数据/测试/文档/交付与风险，再确定唯一修复。全部Work/Task/Mission保存终端入口共用当前组件；schema/不可变output/完整copy/export/调度均按现公开合同，若触及额外范围先分析。非UI合同变更才新增聚焦正向测试，UI只真实操作/人工图审。
5. 候选重新Node构建/新服务复验原失败路径与前后查找/零结果/清除全文复制/完整TXT/主题尺寸/中英；关闭自有页、所有原句柄join0与0模型证明，旧全链保护。新增spec及证据同步三个索引/文档检查；范围提交、fresh fetch/普通merge/完整待推集合审查/正常push原退出0及独立远端核对后继续。未证实或未解决项明确留下，不宣称根治。

## 基线收窄触发点

- 原63478/PID18480、58197/ui，Chrome241807402，稳定行内实际输入FAIL后，第1处/3处高亮且19行可见；baseline-inline-input本人复核。保持query点击展开，稳定截图baseline-expanded-active-search明确变成第3处/3处高亮、视口仍是1—39行，91行不在可见区域。无需首次打字时机即可复现，不能泛称输入偶发。
- 同次复制观察到“已复制”后读剪贴板仍0B，原件另存；产品当前供应器会在实际无选区时复制完整plain，0B不能直接证明该供应器返回空。后续原生事件仅记录选区长度/位置，区分产品选择与工具剪贴板读时序，不把该空值当既定产品根因。
- 当前xterm SelectionService源码明确在原生行数变化rowsChanged时clearSelection；SearchAddon在resize之后延迟findPrevious/noScroll。这与上述现象吻合，但仍需真实事件顺序排除其他触发，尚未实施修复。基线真实API HTTP200、完整payload等于原producer；自有页关闭，原63478→1745f7/0、0模型。仓外诊断Node构建原21920→56037e/0（1分2秒），产品源码无差异。

## 实际事件闭合根因与实施方案

- 观测原87769/PID17716、56137/ui，Chrome241807406。初次稳定行内输入F/FA/FAI/FAIL逐次产生1/2/3/4字原生选区，最终resultIndex0/resultCount3、selection起点x41/y18、viewport7。完整原事件保存diagnostic-inline-events，不把派生数量当UI自动化断言。
- 本人点击展开后同一实例实际顺序：resize-observed at38388.1，仍103列23行/选区y18/viewport7；native-resize at38390.3为153列39行，回调当时旧选区仍在、viewport已0；native-selection at38427.5清为0，fit-returned at38427.7仍0。稍后38732.9原生重选x41/y90、长度4，resultIndex2、viewport仍0。diagnostic-expanded原图与基线相同：第3处但1—39行可见，没有91行。真实事件、安装源码和两份页面复现共同闭合原因。
- 直接触发是FitAddon.fit造成行数变化；xterm在public onResize事件之后继续清空选区，SearchAddon延迟重算时因选区已空，从buffer底向前选最后匹配，同时noScroll保留视口。仅监听public onResize同步补查仍会在后续clearSelection中丢失新选区；修复必须在当前同步fit实际返回后完成。旧路径只fit，没有对已激活查询重建实际匹配；上批只新增方向/反馈，反馈准确暴露原生重排选择，不能修复生命周期顺序。
- 横向影响覆盖唯一TerminalArtifact的全部Work/Task/Mission终端产物、行内/展开及UI缩放引发的真实尺寸变化；主题字体也可能改变尺寸。当前output不可变且一次异步terminal.write，现ready标志却同步设置，查询若先于解析也会进入同一“无选区后延迟重算”机制，需沿该次真实write完成回调收敛。源ANSI/完整tool输出/复制供应器/stripAnsi导出/发布schema/数据库/配置/调度均不改，无迁移或模型路由。没有发现任务调度异常。
- 唯一局部方案：把已存在theme的clearDecorations+findNext(incremental)提为同一refreshSearch；复用原生实际选区作为起点，不缓存第二位置或扫描原字符串。fitTerminal先记当前原生行列、调用fit，只有实际行列改变且query活跃才在fit返回后refreshSearch。原生已清选区时按其公开findNext从第一处重新选择并正常滚到可见位置，仍保留有效原生选区时从该起点查找；不宣称尺寸改变保留同一匹配序号。
- 原生延迟重算随后看到已经有效的新选区，会沿既有“扩展同一匹配”逻辑保持它，不额外定时、不取消库定时器、不访问私有成员、不复制引擎或用循环模拟第N项。初始fit与ResizeObserver均用这一个fitTerminal；无query时保留原生取景，不重查、不制造位置状态。当前写入的完成回调refreshSearch后才标ready，覆盖同一一次写入，cleanup后回调以真实terminal/host存活条件退出，不制造异步任务轮次。
- 风险是尺寸变化可能把已被原生清除的匹配重置为第一处，这是明确新合同；主题/宽度重排保留同序号不作承诺。需原候选失败动作（行内输入→展开、展开输入/前后导航→收起、缩放与原文下载）真实复验，确认当前高亮与可见位置同步、前后/零匹配/清除和原文不损坏。纯UI改动无UI测试，仅类型/Node构建为补充；诊断代码只在仓外构建，正式候选使用唯一生产源码。
- 工具边界：Browser pressKey Ctrl+V明确拒绝，提示虚拟剪贴板无数据；Windows原生窗口清单仅有Gmail标题Chrome，不是本隔离页，因此未操作该用户窗口。此前空clipboard API读取不能证明产品copy返回空，先前存档文本只是工具返回值的证据，不能升级为独立Windows剪贴板证明。原生选区长度4与源copy supplier/真实TXT下载可独立核验当前数据。该工具限制不影响此次已有原生事件+真实页面定位根因，不做虚构剪贴板修复。
- 观测页已关闭，实际API HTTP200/payload仍等于producer；原87769→cc1326/0、0模型。至此根因/影响和方案已落盘，随后才修改产品。

## 候选实机复核与退出回执恢复

- 正式生产Node构建原54191→a83839/0，typecheck原59980→0f0ace/0，renderer检查2cde77/0；已冻结candidate-ui，未带仓外观测变换。原75615/PID24020、59585/ui，Chrome241807410本人复验行内FAIL后展开，稳定1/3且19行可见；Enter2/72、Shift+Enter1/19。第二处收起后按公开合同重置第一处且可见，展开后首次输入同样1/3。100→110→100原生缩放、深色英语、No matches、清除和恢复中文系统主题全部截图留存。TXT实际下载(2)12954B，真实API200/完整producer与原始相等，0模型。
- 上述服务已持久化state=exited/exitCode0，但最后一次原句柄工具输出在上下文截断中未保留，重新join已返回Unknown process id，不能伪造completionChunk或声称取得该原始工具回执。保留缺失说明；用同一冻结正式bundle启动新的confirmation服务，重复核心原失败动作并取得可核对原句柄退出0。原先全部截图仍按其实际服务归属保留。

- 最终确认原41727/PID21416、52244/ui，Chrome241807414从真实侧栏打开同一原会话；本人行内输入FAIL并展开，稳定截图confirmation-expanded-settled清楚显示1/3与第19行。首截图仍在展开前已保留，不作展开结论；自有页关闭。真实公开API200/payload完整等于原producer；首次检查器错误用了/coding/work/session前缀返回400，查阅原capture正式/session路由后纠正，非产品回归。原41727→14d480/0、0模型。
- 原始保护原84384→90fb5d/0：四套历史展示0模型，基线/诊断/确认原退出0，第一候选持久化退出0并明确工具回执缺失；全部payload/原生TXT等于正式原文。继续上批完整92表/36文件/2会话12消息和更早项目、消息、trace、下载保护链。未新增UI自动化测试；纯UI生命周期没有非UI契约变更，类型/构建仅为补充。
- 剩余边界：120行任务以外的大量终端输出与高亮预算未验收；真实独立Windows剪贴板未验收，工具虚拟剪贴板结果不冒充系统证明。当前修复仅保证经验证原生重排后的活跃匹配可见，不承诺维持原生已清除的第N项。
