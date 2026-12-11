# 消息展开层级偏移与共享几何来源

## Recall

用户要求本人持续分批调查UI（User Interface，用户界面）、功能与缺陷，先根因/影响分析和spec（规格），再修复、可见GUI（Graphical User Interface，图形用户界面）内Browser Use原生交互与原图人工复核、聚焦正向合同、准确openai/gpt-6.1-sol流式真实任务、清晰提交、上游普通merge及正常push。禁止子agent、桌面操作、额外branch/worktree、UI自动化测试；已有凭据与完整模型目录及不限模型请求已授权。inbox-runner.ts为其它修改者所有，持续保留，不修改/暂存/回退它。

上一轮979dd93d3、198e1d459、bc58f435f已正常push并核对远端；本人产品改动为停止中提交保序和多行队列编辑，非本人34909输出流修复与6729通用提示词已经原checker和真实请求核验。46个数据库源、1份文件档案、3039条规范消息永久只读；当前最终保护清单来自上一轮pending-delivery-protected-manifest.json，不误用旧45源历史清单。原始171项用户删除和全部并行改动保留。本批起点完整HEAD/status/index、相关原件/差异在私有目录保存；开始调查时HEAD为55748772d，正式落盘起点已由其它修改者推进到2a8553b43cafa144ec6a88b2ee4e706611a603a9，不冒称本人交付。原CSS/架构/受保护Runner均无差异，loop.ts有4600字节并行差异，保留。上一轮属于实际进展，不是仅状态重述。

已读当前AGENTS、上轮Recall/最终交付证明、overlay-typography架构、messages.css相关完整段落、共享disclosure-leading、DelegatedContextDisclosure、CardParts两类生产调用、inspector紧凑图标覆盖、design-language的图标/间距/边框定义、原视觉重构记录与CSS（Cascading Style Sheets，层叠样式表）检查器spacing判定。全仓搜索两类selector与同语义图标/导轨实现、公开summarize入口、界面缩放服务与Appearance面板。当前检索产品路径没有UI自动化测试，不扩扫、不运行旧UI测试。已查阅[W3C Flexbox](https://www.w3.org/TR/css-flexbox-1/#align-items-property)关于auto交叉尺寸的stretch按margin box填充约束，采用原生布局而非第二份宽度算式。benchmark-debug-template技能已在本持续任务中读取，本批复用真实helper及物理180秒无字节活动诊断；不把任务总时长当失败。

## 产品修改前根因、影响与风险

现象证据：上一轮完整check:css-tokens在messages.css准确报告三项：delegated-context body的22px margin、work-details body的7px margin-inline-start和14px padding-inline-start。当前代码仍是这三项复制像素；本轮先再运行原checker，并建立真实页面基线，尚不宣称观察到大范围视觉损坏。

根因来自同一展开几何的平行数值：共享leading box使用--oc-icon-size-medium（默认16×scale），末尾gap使用--ui-gap-sm（6×scale），标签起点为22×scale；context body却分别复制22作为margin和width扣减。work body用7×scale+固定1px边框+14×scale定位内容，其总偏移为21×scale+1，只有scale=1时与22×scale相同。边框--oc-border-width是固定1px，故不能把它一起当作缩放像素拆分。只改成邻近gap值会改变既有对齐；修改检查器或换另一种硬编码写法也没有修复来源重复。

共享leading box与渲染glyph并非同一对象：主区glyph14、inspector glyph12，但leading box仍是16。因此body位置应由leading占位与gap决定，不能错误绑定--transcript-activity-icon-size。ContextDisclosure还覆盖真实compaction，不必运行任何委派/子agent即可进入实际受影响区域。

旧路径未根治：视觉重构已统一leading primitive，但展开body仍沿用局部像素复制，单一默认比例截图不能覆盖固定边框与缩放量的关系；上一轮队列修复正确保留此独立基线失败，未弱化checker或夹带消息布局修改。

影响面为CardParts工作详情与DelegatedContextDisclosure展开内容（包括主区压缩交接和inspector复用）；标签、展开状态、原消息/Tool身份、正文、引用、参与者与数据不变。当前不改任何函数/接口/错误/路由/权限/模型/调度/队列/持久格式，无schema/迁移/发布需求，不触及受保护Runner或原loop差异。若真实运行出现调度、恢复或终态异常，立即按共享机制横向审计，不归咎模型或本地用例。

## 唯一实施方案（真实基线确认后执行）

只在现有共同parent :is(.msg-work-details,.msg-delegated-context)定义一个layout用--transcript-disclosure-leading-size，消费现有--oc-icon-size-medium；共享leading的宽高和body偏移全部消费这一唯一尺寸，gap继续由原--ui-gap-sm拥有，不新增全局token、配置或状态。context body以auto宽度+align-self:stretch填充父容器，单一逻辑margin-inline-start=leading+gap，移除复制width扣减与物理left偏移。work body margin-inline-start=leading/2-border，padding-inline-start=leading/2+gap；总内容起点恒为leading+gap，默认比例保留原7/14/22外观，其他比例正确计入固定边框。保留原颜色、圆角、字体、内距、折叠行为和完整原文。不改检查器或添加例外。当前架构补充该共享几何契约。

风险为flex stretch的长正文/代码宽度、主区与inspector glyph差异、产品UI缩放后固定边框参与位置。实际验收只声称看过的桌面区域与比例，不用静态检查冒称视觉、全角色或移动端覆盖。子agent检视器只做调用和继承影响审查，不为测试违反用户禁止委派的指示；真实compaction提供同一context body生产路径。

## 验收与交付方案

每阶段新空隔离源，Node官方Vite构建静态assets，由项目开发服务/ui呈现，不单独起Vite服务。成对复制授权auth/models，页面本人查看后放行credential usable、catalog projected、准确gpt-6.1-sol且stream=true预检。只复制helper代码、公开README及600行CSV，不重开/绑定/克隆/迁移/重冻结旧运行源。

公开任务从purchase-587.csv读取600行，用真实工具/脚本生成600行audit CSV及Markdown报告；输入数量=(i mod 3)+1、单价=(i mod 5)+2，15行一周期金额120，40周期预期总额4800。输入不向模型给出总额答案。原生Work Send后自然执行，真实checker核对输入保留、600条逐项金额、报告和规范最终答复、原parent与准确流式请求。工具的真实聚合/展开详情在页面逐项展开并截图人工复核，确保多个工具与输出正文可读。

若已有自然compaction就使用其真实交接，否则在该活源完成业务后调用已有公开POST /session/:id/summarize（providerID=openai、modelID=gpt-6.1-sol、auto=false）生成真实流式summary；这是明确API触发，不说成原生按钮。随后从真实页面展开Compaction handoff，原图复核宽度、换行和阅读。若摘要不适用或未完成，保留其真实结果并继续调查，不伪造消息。界面支持Appearance原生90/100/110%缩放，默认与110%分别人工查看上述区域；只操作本源设置，不操作用户窗口或修改浏览器viewport。全部消息自然产生，不注入或拼接canonical消息。

基线记录原CSS三项失败与真实页面；候选只实施上述CSS和架构变更。候选原checker应通过，Node构建和必要类型/文档检查仅作辅助；禁止新增、修改或运行UI自动化测试、DOM断言、截图基线或像素比较。纯CSS无后端契约变化，不添加镜像实现的单测。

每源正常stop、原exec句柄实际join、授权副本成对退役并确认原来源字节相等，再各一次冻结。最终只读核对旧46源及新源全部schema/行/文件/目录/Git/trace，原JPEG（Joint Photographic Experts Group，图像编码）不编辑或转换，公开事实与原图归档根specs/artifacts。更新根/月度/artifacts README并执行当前docs:check。只提交本批精确文件和共享README的本批条目，保留其它改动；fresh fetch、普通merge、完整实际待推集合审查和正常push，不发布Release/tag/PR。持续目标不标完成，交付后继续下一批。

## 实施前真实基线

原Node构建句柄50095实际join 33c665/0，原文档检查82523实际join 32186d/0。可见IAB页面62经原图查看后才放行准确模型预检，原CSS checker句柄73464实际9745d9/1，准确保留三项22/7/14失败；未修改检查器。原生Work Send提交公开采购任务，6个真实工具完成读取、修改脚本、执行和报告/明细复读。独立checker核对原CSV字节、600条明细、总额4800、报告头两行及原用户parent下最终stop答复ROWS=600; TOTAL=4800，全通过；第一次提前检查时仍streaming，如实等待到idle后重跑，不以已显示文字冒称终态。

运行自然触发一次真实compaction，无需调用备用的公开summarize入口；原摘要与执行历史均完整可见。截图03/04为默认文件输出与聚合详情，05确认原生Comfortable=110%，06/07查看其导轨/展开正文，08/09查看真实Compaction handoff正文/标题，10恢复Standard=100%查看同一正文。人工确认两处现有默认布局可读、长路径和正文能换行；没有以截图夸大亚像素漂移。原几何复制与缩放边框错误由源码及原checker证明，视觉证据限定为真实生产区域的基线。此时CSS和当前架构仍无并行差异，按唯一落盘方案实施。

## 候选实现与真实复核

实施仅改messages.css的共享leading尺寸、两个展开body几何，以及当前overlay-typography公开布局契约。没有接口/状态/文案/数据变更。CSS checker在候选可见页面打开后再次执行candidate-visible-css，原checker exit0：12381引用、284全局token依赖无环、62应用样式表/460应用TS/TSX文件符合现有约束；并非UI断言或视觉替代。Node候选原句柄25512实际3ccd53/0，构建2分39秒，保留原构建告警。

候选新空源原生Send同一公开请求，实际5个工具完成原CSV读取、目录读取、脚本创建/执行、报告复读。独立checker再次逐条核对600项/4800、原CSV字节、报告头两行、原用户parent的最终stop答复，全部通过。候选在阈值内自然结束，故完成并idle后调用既有公开summarize API；原句柄13428实际2d6a33/0，validSummary=true，准确gpt-6.1-sol流式生成1796字节规范摘要。基线则有准确predictive-compaction-triggered日志：61702估计token超过61440，真实摘要2212字节。两者的完整原请求均在实际Provider输入中核对（基线9个、候选8个匹配请求），未将夹具或模型自述当作业务结果。

候选原图03/05核对默认文件输出，07/08/09核对110%聚合工作详情及目录/修改正文，10为已稳定的原生Comfortable=110%状态，11为默认聚合正文，12为默认真实压缩交接容器，13/14为110%同一正文和长路径/嵌套列表换行。本人逐图查看，内容/边界/按钮可读可操作。04/06保留滚动或缩放后立即取得、尚未完成绘制的原帧，不充作最终状态证明；后续05/10/11/13/14确认稳定画面。没有裁图、转换、像素判定或UI自动化测试。实际覆盖仅主桌面100%/110%；inspector仅源码继承审查，不冒称全角色、其它主题/语言或移动端已验收。

两源正常stop及原runtime句柄实际join：基线85008→54afe6/0，候选59378→aa4ea4/0。原auth/models副本成对退役、来源字节一致，各只冻结一次。基线11条消息/101表/305文件/257 trace，候选10条消息/101表/305文件/321 trace；共21个实际流全部EOF，17条持久化逻辑活动均done，无传输失败或重试，不把物理与逻辑请求数混为一谈。追加源后的只读保护目标为48数据库源、1文件档案、3060条规范消息，仍须等待完整原checker结束才声明通过。

本机Python wire checker首次因Windows默认CP1252读取UTF-8失败，已修为显式UTF-8并重跑通过原契约；第一次错误未冒称产品失败。没有改产品工具链或运行UI测试。并行e069503d5技能测试提交读取其准确四路径差异、已提交分析/证据及原始checker日志/回执：完整3例17断言/41.687秒exit0，文档362操作26分组通过；只验证当前Office reference/资格合同，不渲染UI，不声称跨平台CI或发布已完成，保留原范围限制；不是本人的实现。

## 保护检查与交付范围

完整保护checker原句柄96484实际d373bc/0：旧46源与新增两源全部schema/数据行、文件/目录、Git状态及原trace均相等，48数据库源/1文件档案/3060条规范消息通过。没有重开或重冻结旧源。公开[原图与真实检查证据](../../artifacts/2026-12-11-disclosure-spacing-review.zip)收录25张未编辑JPEG、公开输入、实际交付文件、原checker结果/退出与join、模型/摘要事实、人工复核说明；完整私有Provider trace和凭据内容不公开。归档逐文件核对原始字节，这是对不可变归档内容的真实完整性验证，不是源码可变摘要。

本批唯一待提交产品/规格范围为messages.css、当前overlay-typography架构、本记录、证据ZIP及根/月度/artifacts三个README的本批条目，共7路径。受保护inbox-runner.ts和loop.ts等所有并行差异继续保留，不纳入本批。随后以fresh fetch、upstream普通merge和完整真实待推集合审查正常push；准确提交及远端包含关系由实际Git回执记录，未执行前不冒称已推送。没有版本更新、tag、PR或发布操作。
