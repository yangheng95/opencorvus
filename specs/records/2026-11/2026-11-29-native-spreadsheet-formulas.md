# 原生工作簿公式

## Recall

- 用户要求本人持续迭代至明确停止，不用子agent、新聊天、分支或工作树；现有凭据与完整模型目录、精确openai/gpt-6.1-sol流式请求不限。每批先完成根因/影响分析并落盘，再实施有证据改进、真实桌面交互/截图人工复核及聚焦正向后台检查，清晰提交/最新上游普通合并/正常push并加入原句柄后继续。禁止UI自动化、合成消息、双源、凭据曝光、Release/tag。
- 前批e6254443d3ba096502a97ca78b11f9caa43e91db已推送，原78826实际加入0、远端/上游/HEAD一致0/0、暂存空、177旧差异保持。6个前端文件接通原structured命中的payload身份和同一JSON reader，6桌面PNG本人查看，类型59487/最终build86909/正常push hook通过。19121361/19272292/19312026加入0，6精确Sol预检200EOF、成对副本/端口/页退役、记忆46idle0。业务读取前批真实3消息6/17.65原结果，不冒充本批新业务模型执行。
- 已知未修：子会话Card投影缺structured列表（10个现有真实structured均root，无可用该区域真实页面，未创建子agent）；原生横向中文类别裁切；精确系统剪贴板回读仍未验证。不得把这些写成通过。
- 本批prepare保护4620旧五表行（841/2361/671/671/76）、23项目原文件/76公开产物/6表格/两项目8输入/三代码/2完成Task23引用59字节CSV。版本0.1.56/schema13、依赖及OfficeCLI1.0.158暂不改变；1398字节私有配置和凭据不打印/归档。三脏索引只加精确本批链接，十月与177差异保持，最后从HEAD部分暂存。prepare不重复执行。
- 新候选来自功能完整度调查，非用户新增的具体表格要求：结算工作簿若能用原生公式表达随明细重算的合计，可减少写死总额的交付限制。现有office.spreadsheet@1明确只接收字面标量；tool描述、Skill与profile文档均排除公式/重算。不能把这种明确边界直接叫bug，也不能要求模型越过现有声明。
- 已读office-document的Cell/schema、作者set命令、native cell readback，以及工具描述、office-spreadsheet参考和当前扩展架构；interactive spreadsheet有独立格式的公式能力，不等于原生XLSX profile已支持。原生OfficeCLI1.0.158的公式写入、依赖重算、读回及真实PNG表现尚未知，先核实成熟原生能力；禁止自造公式引擎、假缓存值或第二份工作簿实现。

## 调查计划（实施前记录）

1. 读取原生运行器/锁定包/现有原生验收脚本，分别核对5受管文件和官方当前原生能力。只在自有临时文件上通过项目Process与既有runtime环境调用，不裸启动OfficeCLI，不执行未知来源软件。
2. 以真实6笔带符号源数值构建最小原生工作簿探针，检查公式是否由原生API保存、结果能否正确重算、原值/类型/格式/公式的原生读回、Office包检查和实际预览。真实source不改，原生能力不足处明确未知或未达成，不以XML字符串或手填缓存替代功能。
3. 全仓搜索schema、调用、相同能力、检查器、Skill/materialized payload、profile/qualification版本和历史决策；若能力可被可靠限定，先落盘完整根因/影响及新契约设计再实现。若证据不足，不承诺公式能力，不把“尚无证据”放宽成通过。
4. 获得可验收实现后，由本人用正常开发/ui实际提交结算工作簿业务任务，目标模型精确Sol流式且无子agent；检查实际声明/请求、inspect/validate/deliver收据、可编辑文件、实际桌面预览和截图，聚焦正向原生测试。无UI自动化、不单开Vite、不借用用户应用窗口。完成保护/排空/退役、清晰提交/上游合并/push后继续。

## 已完成能力调查与根因/影响分析（实施前）

- 现象与边界：现有XLSX可以交付17.65字面总额，但author schema只接收string/number/boolean/null，无法把“由前面金额单元格求和/计数”保存为公式。直接触发是候选完整度场景：保留6笔真实金额并用原生SUM/COUNT表达汇总。这是新增限定能力，不把原公开literal-only契约称为缺陷。
- 数据流根因：Cell联合及作者唯一set/value/type分支没有公式对象；readOfficeSpreadsheetCells只保留text/type/numberFormat，丢弃原生formula/computedValue/evaluated/cachedValue事实；作者验收把String(value)当全部期望值。只改prompt或让模型写以=开头的字符串会破坏原字面文本合同，并没有原生公式。前批number-formats规格明确保留了这个边界，没有应当悄悄保留的旧公式实现。
- 原生证据：受管包5文件验证、实际OfficeCLI1.0.158的help xlsx cell给出formula属性（不带前导=）。对150字节原结算CSV的6笔值，通过既有Process.runHost与runtime环境在自有probe文件执行真实create/batch/get：SUM(C2:C7)=17.65、COUNT(C2:C7)=6、SUMIF退款=-6。仅修改probe的C2由15.20到16.20，get实际computedValue变18.65/evaluated=true；恢复后17.65。原CSV未改。SUMIF只是调查证据，不纳入本次限定合同。
- 缓存事实：写入明细变化后OOXML的SUM缓存可能缺省，get仍返回实际18.65计算值；恢复后的源包再次含17.65。必须区分公式、原生计算值及可缺省缓存，不能手填缓存或声明所有时刻缓存均存在。native-html的只读命令前后真实源字节相等。
- 已进入真实检查器：inspectOfficePackage通过（1表/10 ZIP项/8553展开字节）；同一renderOfficeHtml使用Node25.7.0/Playwright1.59.1/Chrome157.0.8103.38产出219×385 PNG及PDF，本人view_image看到6笔金额和17.65/6/-6.00。该图只证明原生技术能力，不冒充应用页面或Provider端到端验收。
- 权威资料：[OfficeCLI官方源码与功能说明](https://github.com/iOfficeAI/OfficeCLI#formula--pivot-engine)说明原生公式引擎；当前上游声明不等于锁定版本全部能力，故决策以本地1.0.158实际输入/输出为准。不安装、升级运行时或执行网页安装指令。
- 全仓影响：AuthorOfficeSpreadsheetInput的定义/联合入口、tool/work-artifact描述、office-spreadsheet参考及生成builtin-payload、profile registry的toolSchemaRevision和生成qualification matrix、packaged-acceptance以及office-native-lifecycle/office-spreadsheet-plan正向检查。filename/windows-device入口复用同一schema但名称合同不变；Provider结构联合fixture仍应按当前声明接受literal案例。当前架构04-extensions为公开事实来源。Office文件检查、inspect、validate与deliver均经现有唯一package/runtime/renderer/收据链，不增旁路。
- 公共数据与交付：原消息、既有Office文件/收据/产物及数据库schema13保持，新author产生新不可变XLSX和审阅收据。输入schema增加明确对象变体；literal字符串（含=1+1）继续原样作为文本，无协议兼容层或双读写。不改LLM调用形态、角色工具授权、编排/恢复/队列机制；未观察到这些机制异常。0.1.56、依赖与原生锁定包保持，不发布/tag。

## 实施合同与验证设计

1. 仅新增同表、向上、字面数值区域的原生SUM/COUNT：单元格对象为`{formula:{function:"SUM"|"COUNT",column:1-based整数,start_row:Excel行号,end_row:Excel行号}}`。column在当前表列内；起始>=2、end>=start、结束严格早于公式所在行；被引用格只能为有限数字或null，不引用字符串/布尔/其他公式。限制进入现有profile层的统一表数量/列/行上限，再由schema作原计划数据完整性校验。没有任意公式字符串、跨表、外部引用、循环或新公式引擎。
2. 唯一OfficeCLI适配器把该闭合对象序列化为`SUM(C2:C7)`/`COUNT(C2:C7)`写同一set.formula；数字格式同样适用于数值公式结果。原标量继续显式value/type；不把原文本推断成公式，不写伪缓存。原生writer/计算器是唯一计算实现。
3. native cells在有真实formula时投影formula/computedValue/evaluated及可缺省cachedValue；作者必须核对原公式身份、原生evaluated=true/有限数字结果、view text与get的同一计算值、类型及格式，缓存存在时核对数值一致。缓存缺省不是第二条计算路径；仍只用实际原生computedValue，不能用作者预填期望值替代计算。原literal readback合同保留。
4. 同步工具描述、参考、唯一生成builtin payload和qualification matrix；组合tool schema修订为work-artifact-office@4，现有qualification入口补上原生SUM/COUNT及空数值区域的全链真实检查，不另设资格门或renderer。校验/交付继续完整有序页图与不可变源/收据绑定。
5. 正向plan测试覆盖原标量、SUM/COUNT对象及明确字段错误合同；原生真实checker覆盖6金额17.65/计数6/空数值区0、公式身份、类型/格式/源与交付及实际渲染图。不存在UI自动化或源码文案验收。最终本人在正常开发/ui提交真实结算工作簿任务，核对精确Sol流式请求和实际工具声明、最终文件及页面截图；独立检查原生公式实际重算，并如实限定未测试的Microsoft Excel客户端行为。

## 实施中的完整声明核对

- 重新搜索当前内置Skill发现主SKILL.md的description也明确排除公式；这与新增限定对象会形成模型上下文冲突。已先保存原文件，将同一入口描述同步为字面值及限定SUM/COUNT，不另建Skill或改变工具授权。随后重新生成唯一builtin payload，并在最终检查和真实请求中核对当前声明。
- 首次正向plan测试的默认locale期望写错为zh-CN，实际现有默认是en-US；已把该中文业务案例显式传locale=zh-CN，未改产品默认。原9个聚焦输入/错误合同随后全部通过。

## 已实施与真实验收

- 唯一Cell联合增加严格SUM/COUNT对象，统一8表/12列/40行上限进入profile registry；数据完整性校验返回精确列号、向上范围或字面数值区域错误。唯一OfficeCLI writer写formula属性，原值/类型/格式路径保留；readback/inspect投影实际公式与计算事实，作者核对原生计算值、公式身份及格式。无自定义计算引擎、预填缓存、兼容分支、数据库迁移或renderer改动。
- 当前工具、内置Skill入口与参考、唯一生成payload/qualification matrix及当前架构同步；toolSchemaRevision为work-artifact-office@4，现有office-spreadsheet-packaged-lifecycle@1扩充同一真实检查器，不新增资格门。
- 9个正向计划/明确错误合同、9断言通过。core typecheck原57377实际加入0；真实profile checker原21442实际加入0，完成author/inspect/validate/receipt授权deliver重校验。原生4表格PNG本人逐张查看，包含SUM=17.65、COUNT=6、空区域SUM/COUNT=0，原字符串=1+1/前导零/布尔/数值格式保持。
- 本人在正常开发服务run194的真实桌面/ui，从侧栏选北仓项目后通过输入区提交新任务；首次手写无sessionID的directory链接不属于现有链接合同，显示明确错误后沿现有项目入口恢复，未改产品路由。实际会话ses_hOJ4Khupnv1JirhHxL5J产生13条真实消息，最终stop；11工具调用全部completed，实际author→inspect→validate→deliver各一次。模型读取实际PNG与PDF，并按现有资料与工具完成，无脚本或子agent。12份实际模型请求的作者声明均含限定SUM/COUNT对象、1–12列范围及严格对象。
- 实际交付《北仓原生公式结算.xlsx》4842字节、1表/8行/4列，C8原生SUM(C2:C7)=17.65、D8原生COUNT(C2:C7)=6，native inspect与独立openpyxl实际公式/缓存/数值类型/格式及源CSV六行逐项一致。实际下载菜单落盘文件与规范源逐字节一致；150字节源CSV保持。
- 本人桌面展开文件并选择“适合整页”，真实截图完整显示N01–N06、-4.85/-1.15退款、0.00及17.65/6，正文和控件中文、原文件身份保留；另查看实际业务PNG。仅在自有交付副本把C2改16.20后，原生get实际SUM变18.65、COUNT仍6，公式/格式保持；读命令前后副本字节保持，SUM缓存此时缺省。原下载/规范交付仍是原4842字节，未宣称Microsoft Excel客户端验收。
- run194原36040实际加入exit0；15个精确gpt-6.1-sol请求均streaming/HTTP200/settled EOF，凭据、目录投影与实际模型预检分别通过。停止前排空，auth.json和models.json成对副本清除，64994端口与自有241805687页面退役。5受管文件仍为OfficeCLI1.0.158；记忆47/idle/0pending/0dropped。
- 4620旧五表行、23原项目文件/76公开产物/6旧表格/两项目8输入/3代码/2完成Task23引用及59字节区域CSV检查通过。0.1.56/schema13、依赖/锁定运行时保持。docs:check 354操作/26组、architecture-index 20文档通过。未新增、修改或运行UI自动化。
- [证据目录](../../artifacts/2026-11-29-native-spreadsheet-formulas/README.md)保留28直接证据、55项原字节ZIP与7张本人查看的PNG；没有凭据/私有配置。系统剪贴板精确回读、子会话structured投影和横向中文图表裁切仍未解决，不计为本批通过。

## Git交付范围

提交限定为表格公式实现、同一工具/Skill/架构声明、生成物、聚焦正向输入及原生全链检查、本文与证据和三索引本批链接。三索引从HEAD构造仅含本批链接的暂存blob；177项既有工作区差异及十月索引保留。按仓库规则正常提交，fresh fetch/普通合并上游后审查完整待推送集合，正常push并加入原句柄；实际提交、远端一致与原句柄结果记于本批scratch的delivery-result.json，不在提交后追加未提交记录。
