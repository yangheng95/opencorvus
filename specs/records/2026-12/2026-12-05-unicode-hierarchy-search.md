# 树状图的 Unicode 搜索漏项

## Recall

用户要求本人持续按批迭代直到明确停止；不用子agent，不创建额外分支或工作树。已有凭据及完整模型目录成对使用已授权，精确openai/gpt-6.1-sol全部流式且请求不限。先完整根因/影响/spec，再修复、聚焦正向非UI数据契约、真实Windows桌面交互和本人截图复核、实际任务验收、清晰提交/fresh上游普通合并/正常推送和独立三端一致后继续。禁止UI（User Interface，用户界面）自动化/DOM（Document Object Model，文档对象模型）断言/负向核心测试/伪消息/双源/无效可变源码摘要/发布操作。

前批f057d2150ced3282c5c5370c1957ec8dbf197271修复源CSV（Comma-Separated Values，逗号分隔值）科学计数文本超Decimal范围错序。13项27断言、类型/真正Node构建/国际化/renderer/docs/架构通过；两真实输入两自然停止、12精确Sol物理200 EOF（End Of File，流正常读取终止）、八逻辑完成，15本人原生图和四实际下载。304完整生产消息/各92表全行及所有文件目录/Git/trace/下载只读保护通过；两个自有页/原observer/runtime实际正常join，配对副本退役/源auth/models全bytes一致。九文件149新增9删除、130成员1323235B无秘密归档，d0150a提交、6b21a5 fresh合并仅此项、push原35579→c012cc实际0且完整钩子通过；ddc4b2本地/上游/实际远端一致0/0/index空/原178状态与五用户索引保留。本批不得重开或重冻旧源。

本批scratch为C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261205-unicode-hierarchy-search。沿用已读computer-use与benchmark-debug-template，单人原生AX（Accessibility，辅助功能树）、鼠标键盘及实际截图。先保存当前状态/五共享索引全文/拟触及源及差异、新普通九节点JSON（JavaScript Object Notation，JavaScript对象表示法）及独立期望，复制已完成的Node UI完整资源；真实基线、候选分别新任务、新数据库、新原输入副本，不复制旧消息。恢复先重读Recall和末尾实际证据。

## 修改前根因与影响分析

已读artifact-tree全体、TreeArtifact唯一query/setFilter/分支与属性/键盘路径、json-artifact、text-search与util/unicode-search及锁定Unicode17.0.0生成数据、现纯树测试和共享搜索算法检查、07-panel6550起/8660起合同；读12月3日tree-node-properties、12月4日tree-long-content及12月5日tree-keyboard-reading/tree-query-expansion相关记录。历史查询展开调查已明确撤回，原生逐字符输入会产生中间查询，不能据此再制造展开bug。本批使用一次paste实际查询值。树现有完整字面短语合同应保留，不扩为跨词或正则搜索。

全仓定义/调用搜索定位：normalizeArtifactTreeQuery当前仅trim().toLowerCase()，createArtifactTreeSearch预索引label/description/metadata键值拼接文本也单独toLowerCase()；唯一Tree组件同时用该normalized值控制搜索及“新查询自动展开”。纯服务也覆盖jsonArtifactTree产生的规范JSON检查器；InteractiveArtifactPart覆盖真实tree@1发布。共享text-search.normalizeSearchText已经复用util/unicode-search的锁定Unicode简单大小写折叠，代码编辑器、对话及其它本地搜索使用同一权威数据。本批不修改通用折叠表、字符串显示或Unicode版本。

077898真实函数输出证据：源“站点 ος”的query“οσ”返回空，query“ΟΣ/ος”命中；源描述“µm”的query“μm”返回空，原符号query命中；原metadata键“ſerial”的query“serial”返回空、原字形命中。共享normalizeSearchText分别投影为οσ、μm、serial，普通toLowerCase并不实现这些完整简单折叠等价类，希腊大写还受词尾上下文影响。现象是搜索结果漏掉真实节点/祖先，源数据没有丢失，不是模型改写。直接触发是读者输入合法大小写等价字形；根因是树保留单独的lowercase语义，与仓库当前权威搜索数据不一致。旧测试仅ASCII大小写、数值、普通属性和字面短语，没有覆盖等价非ASCII字形。真实UI影响须用新任务确认，函数结果不冒充视觉验收。

影响为发布树和规范JSON树的节点发现、相应祖先路径/计数、查询驱动显露及同一查询阅读状态；原顺序、父链、属性原标量、键盘遍历、作者原文和导出不能改变。没有新路由/公开签名/错误类型/配置/数据库schema（结构）/持久格式/版本，不涉及迁移。没有调度、队列、唤醒、恢复、并发或终态异常线索，不触发共享执行机制审计。未证明其它搜索器存在同因，禁止扩大为全仓清理。

## 单一实施与验收方案

先真实基线：九节点/两根普通合成检验名录，含三种真实希腊字形标签、µm原描述、ſerial原键、0/false/null/空串、字面符号及中文。Sol只读原文件并真实发布一份完整tree@1，保留全部源节点/原序/父链；本人进入实际树，用一次paste核对οσ、μm、serial及原形对照，查看计数/真实父链和原文，保存实际失败图。本人下载完整发布JSON和原文件，正式资源bytes与全部发布字段/自然工具消息归属检查；不靠名称或模型自述断言。

确认后仅将树query归一化接入现normalizeSearchText这一事实来源，预索引同一共享归一化；删除两个独立toLowerCase路径，保留当前完整字面短语拼接及祖先集合算法，不引入新fold、fallback、宽松匹配、状态或配置。现有normalizeArtifactTreeQuery名称作为同一既有合同入口直接指向共享函数，不保留旧实现。查询语义变化风险为等价输入现在共享同一normalized query，因此应保持已手动收起的同一查询阅读选择，不因字形改变虚假重开；跨真正不同查询则按既有行为显露。纯数据测试覆盖全部三类节点字段、各实际等价输入和祖先结果、普通字面短语/符号/原序，明确输出；先旧实现失败再修复，不新增或运行任何UI测试。

07-panel同步唯一折叠/字面合同，类型、真正Node Vite构建、i18n/renderer/docs/架构相关检查。候选用当前新构建、新的真实Sol任务/正式发布与原输入，实际中英文搜索/原形/同查询收起保留/跨查询显露/清除/键盘阅读/完整JSON下载本人截图复核，恢复中文和系统主题。真实JSON规范检查器若未进入，不声称该视觉覆盖；纯jsonArtifactTree接线数据合同单独验证。

正常observer实际join→health200→源runtime实际join→配对副本退役→唯一完整生产消息/92全表/所有文件目录/Git/trace冻结；只读保护扩展此前304完整消息。完成三个索引本批追加、实际文档检查、白名单逐成员回读和实际凭据零命中归档、清晰九文件提交/fresh上游普通merge/正常push原实际join及独立三端一致后进入下一批。未证实或未达成处如实记录。

## 基线实测与实施前收敛

575492保存原178状态/五共享索引/三目标文件完整原文及差异，新的普通九节点原输入1398B，完成Node UI446资源32242105B复制。8a6511仅追加三个索引，c11e7e文档0。runtime原86473/P13792/62250，独立根Hertf4/runner-13792-V8Ssf9，预检ses_hTExYESVDRyrIa7PAPXC精确Sol凭据usable/目录projected/实际模型全流式通过；285d12正式446资源逐bytes200，observer原8414/P38884/85b97b HTTP200。

首个浏览器创建因不支持visibility参数被拒且没有创建页，去掉该选项后正常创建241808799。自拼directory-only URL显示无效工作区链接，未发送任务；通过真实“打开项目 p”后进入正确新对话再一次Send，f86b09正式确认ses_hQs4yxArGtRjIigGgkQT/prj_hnOBFC8gQB9bVaKsh8XU，31秒自然完成。以上操作问题原样记录，不是产品新缺陷，也没有刷新用户窗口或替换验收渠道。

真实发布art_g0Vcvo33t00FzBlIAqRX、实际producer prt_g0Vcvo1DS00Cr5GABpL5。本人展开真实作品，用一次paste“οσ”只见normal-sigma及两个祖先（3节点），另两等价原标签漏项；“μm”“serial”均显示0节点；粘贴原形“ſerial”则显示真实long-s/line/root三节点与原metadata键及值。真实原件阅读器显示1398B源内容，原生下载原件及1397B完整发布JSON。七张原生图逐张本人查看；输入后首截可能仍是前一渲染，按新状态重新截图后才作为证据，没有UI自动化或DOM断言。

首checker ce6ffc实际1是检查工具错误地把tool envelope当扁平payload；c03fd1实际输入键schemaVersion/title/content，b5e16a读取当前canonical函数822–830确认唯一展开合同。只修checker按现content读取，1b9acf重跑0，完整原输入、正式Read资源200/1398B、完整九节点真实发布及自然Tool/Part归属、两原生下载内容通过。原失败日志保留，不把它算产品失败。

observer8414→ad4271实际0/610事件12状态，9e81f7 health200后正常stop，runtime86473→df5782实际0；八精确Sol物理全流式200 EOF/六逻辑done，无重试。成对副本退役且原auth/models全bytes一致。ab0853记录实际join；3be94d唯一冻结6+2完整生产消息，92c5c8唯一92全表/81文件268096B/两Git四trace冻结。025a2e生产checker实际0：使用真实MessageStore逐完整消息相等、当前canonical函数和findInteractiveArtifact逐完整持久payload相等、自然producer归属及artifactExports导出与本人1397B下载完整bytes相等。原件没有改写，完整发布没有漏节点；现在根因与影响已证实，才实施上述唯一共享归一化替换。未进入Task规范JSON检查器，其视觉覆盖不声称完成。

## 实施与聚焦检查

c8c0f5旧产品聚焦纯数据检查实际1：原12项通过，新增七项正确Unicode节点/祖先/查询键/JSON接线契约均失败，32断言。产品只在artifact-tree引入现normalizeSearchText，现normalizeArtifactTreeQuery保留原string→string公开签名，直接指向共享函数；预索引同一归一化，两个旧小写路径删除，无另一匹配器。现literal短语和祖先算法保持；07-panel五行同步。7bbd5a两份相关纯数据测试62项79断言通过，包含原JSON精确数字/父链/语法错误契约；未运行任何UI测试。

overlay类型原3991→3e2685实际0，真正Node Vite构建原7018→689dcc实际0；国际化f70899、renderer a8fc1f、docs c57575、架构4ed574均实际0。现在才复制完成的候选构建与新的普通输入，启动新的独立真实任务；封存基线保持只读。

## 候选真实任务与双语桌面验收

5c5930候选新普通输入及完成Node构建复制446资源32242089B，实际join后才启动；fbb24e正式资源全部200/完整bytes一致。runtime原26580/P8964/51037，独立根skgO4y/runner-8964-WB2xRw，配对预检ses_hzparyHTKn4VusIjqzBv精确Sol可用、模型投影及流式通过；observer原53985/P28784/481d78 HTTP200。自有页241808803通过真实“打开项目 p”一次Send，e9074e正式确认ses_hb8xMm2peMM94AeBkkWk/prj_huGAmKUPp3u2ZKUOLcXl，35秒自然完成。真实发布art_g0Vcvqbf000sddkuWdjw、producer prt_g0VcvqZoH00TjdxG2rQI；没有重用旧数据库或原消息。

本人真实中文展开树，οσ查询显示三种原标签及line/root真实祖先共五节点；手动收起line后整值替换为等价ΟΣ，仍保留收起且计数五。切换到真正不同μm查询正常显露micro及祖先三节点，原µm描述、0/false/null/空串四属性完整可读；ASCII serial正常显露原ſerial节点和两个祖先。字面[A+B].*?只命中实际归档父叶两节点。清除恢复九节点，End实际到末字面叶，Home/Down/Right沿真实root→line→首希腊叶移动并有原生焦点。中文serial筛选中实际下载的树仍为完整九节点；原JSON经真实只读文件读者下载。

关闭作品后真实设置切英文、重新展开，ος查到全部三种原标签与五节点，µm和ſerial原形各显示正确三节点，控件/属性标题/计数/键盘提示均英文、作者原文保持。展开后一个旧AX索引输入被拒且未发送，重新读取当前原生树找到正确字段后成功，未使用DOM或浏览器测试。最后清除查询、恢复中文/跟随系统主题并关闭自有页，仅原Gmail保持。候选十四张/基线七张共21张截图逐张本人查看；没有声称滚动窗口单图包含所有九节点。Task规范JSON inspector未进入视觉验收，纯jsonArtifactTree接线合同已单独通过。

3cd3f7候选真实业务checker实际0：原1398B完整文件、正式Read资源200/全bytes、完整九节点发布及自然Tool/Part归属、本人“模拟检验点名录 (1).json”1398B和“模拟检验点名录｜层级与原值 (1).json”1397B全部内容正确。observer53985→a462ac实际0/605事件12状态，dfd9bd health200后正常stop，runtime26580→4ee75e实际0；八物理精确Sol流200 EOF/六逻辑done、无重试、配对副本退役且源auth/models完整bytes保持。688fdf记录实际join，b42a43唯一6+2完整生产消息，b552fe唯一92全表/81文件268095B/两Git四trace冻结。c0cb29生产checker实际0，真实MessageStore完整消息、canonical函数/持久payload与自然归属一致，现artifactExports完整导出与本人1397B文件逐bytes相等。

本批两真实输入/两自然停止、16精确Sol物理流/12逻辑完成、四本人完整下载。修复范围仅当前纯树搜索服务及其正向数据契约/07-panel，不修改模型提示词、工具/schema或控件，也不扩大既有literal搜索语义。

来源保护原57369→51733d实际0：此前304加本批16共320条完整生产消息、各源92表全行/所有文件目录/两Git四trace/本人下载bytes只读一致；两个本批observer和runtime均原句柄正常join，自有页均已关闭，成对凭据及模型目录副本退役。用户原171删除/五共享索引全文/两个未跟踪目录保持，范围暂定九文件，仅三个索引本批追加入暂存。

最终文档9c7aec实际0。c82652白名单归档135成员、2584613B原始内容、1687063B压缩文件，逐成员完整回读相等且实际凭据零命中。拟交付九文件包含单一树服务、聚焦纯数据测试、07-panel、记录及证据README/ZIP和三个本批索引追加；不发布版本/tag/PR。
