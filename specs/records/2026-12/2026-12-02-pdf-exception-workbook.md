# 从PDF经营简报到可编辑异常订单工作簿

## Recall

用户要求本人持续迭代至明确停止，不使用子agent、委托、新branch/worktree；模型请求不设次数限制，现有Provider凭据与完整models目录成对授权，精确openai/gpt-6.1-sol流式。先调查根因/影响并落specs后改产品，真实桌面任务/截图本人复核，聚焦正向非UI检查；禁止UI自动化。范围清楚提交、最新上游普通merge、正常push原执行实际0、独立远端/工作区/原件复核，然后下一批。

本批起点main/origin/main 1112c31f8561f6e4a11ae166fbcc6998278206d1。上批补齐共享PDF阅读器F3/Shift+F3和Ctrl/Meta+G复用现有查找，中英文真实Chrome逐步验收，类型/i18n/Node构建0；11文件提交，normal push11398→67ecf6/0，独立34182→c87ed4/0。remote/upstream/HEAD一致0/0/index空，原用户178状态和五索引保留；30ZIP成员2361751B/1558711B及两张原生截图与源bytes一致。两个只读viewer0模型请求，34资源各自清理；原92表58消息75文件与全部历史保护链通过。本批不追加旧模型会话。

已读唯一read工具的PDF规范快照/附件路径、Provider transform的OpenAI Responses原生PDF MIME契约、04-extensions当前Office能力/汇总公式/真实图表合同、07-panel共享PDF/文件预览合同及内置work-artifacts的office-spreadsheet参考。先前尝试的04-work-execution.md和session/prompt.ts不存在，已通过rg --files确认实际04-extensions.md和session/prompt/目录；这只是调查路径错误，不是产品缺陷。已检索原生spreadsheet计划/native检查文件，尚未运行；不把它们当UI验收。尚无本批已证实产品缺陷，不预设补丁。

## 真实任务与隔离方案

用上批已正式交付并原生下载的117915B三页PDF作为唯一业务输入，在新隔离开发/ui通过真实附件上传，要求独立完成一个可编辑异常订单Excel：六异常、原数量说明、销售/退款/净额、来源页，原生跨表汇总和同源净额图表，实际检查/校验/查看预览后发布正式下载并保存outputs。新项目不给原CSV或独立期望答案。独立checker在发模型任务前用既有冻结原CSV的Decimal逐订单四舍五入预计算六异常及总额，随后核对真正XLSX原生内容/公式/图表引用、PDF源身份、交付引用与实际原生下载；不能把模型自述当证据。

新runtime复制完整auth.json和models.json，仅owned目录可用；先分别检查凭据有效、目标模型投影及实际请求精确模型/streaming，再通过真实页面提交任务。无限次数不是跳过流/持久活动检查；物理失败照原样留存，实际HTTP200 reader EOF、持久逻辑done/真实重试生命周期和最终业务事实分别验证，不用旧严格transport-only门槛重跑掩盖失败。主任务明确独立完成、不委派；本人也不使用Codex子agent。

任务期间不更改原旧业务DB/消息/附件/下载或用户进程；新候选服务、浏览器tab和凭据副本有明确owner，结束后正常停止并join原执行、核对源凭据原始bytes、删除owned成对副本。新业务原始DB全部表/完整消息/所有文件/请求事件与项目Git最终只冻结一次，后续只核对。截图必须本人实际查看并区分加载帧；不运行DOM、组件、快照、Playwright test、源码文案或像素断言。

## 发现问题后的实施约束

若读入、金额、可编辑公式/图表、交付引用、下载或页面操作出现可重复问题，先保存工具输入/输出、实际源件/事件/截图，分析触发、控制/数据流、旧路径、所有定义与调用/公开合同/测试/文档/风险，再补实施方案后改唯一实现。若涉及调度/唤醒/恢复/终态立即按共享机制审计全部生产入口、occurrence执行轮次、串并行/多项目/重启/重试，禁止降级为偶发。没有真实问题则继续体验调查，不用只含验收记录的提交冒充产品改进。

## 上传限制与任务路径调整（提交模型任务前）

原生Chrome241807059进入60383/ui。无session的手工directory链接被界面明确拒绝；从侧边栏“打开项目: project”可正常进入，前者不是受支持链接回归。真实“添加支持的文件”进入filechooser后，扩展setFiles明确要求Allow access to file URLs权限而失败；按工具文档向用户原文说明，没有更改扩展权限、借HTTP包装file地址或尝试原生窗口绕过。上传这一项标为未完成，不能把后续项目读取当作上传通过。关闭owned tab后继续已授权的项目文件任务：将同一117915B原PDF逐字节复制到新owned项目inputs/经营简报.pdf，独立期望答案仍只在外部scratch；更新任务正文为明确本地来源，记录精确输入bytes和项目Git提交，在真实页面发模型任务。runtime原始脚本保留其初始上传意图，不改写为伪称当时已经复制输入。该调整不修改产品、Provider或安全配置。

## 原始真实任务结果与目录缺口

60383/ui原生Chrome241807063发起，主会话ses_hD48ypsaUKcNeSa9L1IB明确独立执行，只有预检和主会话两个Session。22次精确Sol流全部HTTP200/源reader EOF，21持久逻辑活动done，0 transport失败/重试；目标自然complete。原runtime88553→da5527/0、observer47297→f147a2/0，成对凭据副本正常退役、源auth/models bytes均保持。92表/55文件2182359B、两会话23完整消息与原请求事件/项目Git只冻结一次，不追加原业务。

原工作簿10891B、正式预览678927B均真实页面下载并与正式交付URL精确bytes一致，outputs原XLSX也一致。三张真实PNG与桌面三页均本人查看，包含六异常、原生跨表汇总、真实同源柱状图和完整口径说明；独立期望为6笔、10091.27/2454.99/7636.28。首次author将列宽填87，正确收到上限80的tool-input-invalid，模型自行改80成功；不把该合法错误当软件缺陷。初次校验PDF与正式delivery重新导出的PDF URL因生成元数据不同，前者不能作为后者下载身份期望；原错误645abd保留，正式引用核对通过，两PDF三页全文一致，阶段身份记录含两份元数据。business-native-complete.jpg显示自然完成标题，画布处于关闭展开窗口后的重绘加载帧，不能宣称该图是完整工作表画面。

可观察功能缺口：实际工作簿有三张已命名工作表，但派生PDF的get_toc为[]。原生Chrome241807071在51296/ui只读历史viewer展开同一正式文件，点击“目录”明确显示“此PDF没有文档目录”，baseline-workbook-outline-empty.jpg本人查看。用户只能按页码找表，无法按“异常订单明细/异常子集汇总/口径说明”导航。这是新导航能力缺口，不是既有PDF目录解析回归，也不把金额或图表正常行为包装成失败。该viewer复制DB而未改行，原资源新namespace精确投影20文件；原exec72064→e699dc/0、0模型请求，核对绝对source/target同属附件根且不同后仅清理owned target。

## 根因、影响与实施方案（产品修改前）

唯一office-html-render.ts生产Node sidecar逐.sheet-content截图并按实际box设置每表PDF纸张，最后page.pdf只指定printBackground/preferCSSPageSize，未启用outline/tagged。受管理OfficeCLI导出原10891B源的baseline探针697c53/0，完整包manifest已验证，实际HTML三个caption各含真实表名，均是sr-only caption且无heading语义；生产适配将它们显露但不产生PDF目录。原生基线三页仍无书签。因此根因在导出选项/结构语义，读取器已有PDF.js getOutline与LinkService真实目的地跳转路径，不能在界面硬编码第二份工作表目录。

全仓搜索当前实现/调用/版本/历史：renderOfficeHtml由Office document/spreadsheet及presentation生命周期共用；XLSX专属分支已处理caption、换行行高和图表锚点，renderer版本唯一xlsx-layout@4出现在该出口、04公开合同及真实office-native-lifecycle测试。07现PDF目录合同消费源PDF现有目录，保持原内容/层级/目标；2026-12-01-pdf-outline-navigation记录已验证通用reader，不能复制导航实现。真实native spreadsheet checker由office-spreadsheet-native.test.ts准备锁定包后进入office-native-lifecycle.test.ts，验证真实Office源/公式/图表及PDF.js解码；它不是应用UI测试，所检索目标没有负向核心断言。数据库schema、模型工具参数、LLM流式、调度/队列/重试/多项目隔离没有改动，不适用迁移或调度横向修复。

采用成熟现有能力：[Playwright官方page.pdf合同](https://playwright.dev/docs/api/class-page#page-pdf)明确支持outline和tagged，默认均false，仓库实际1.59.1高于引入版本1.42；不会引入PDF重写器/平行序列化。只在XLSX现分支将真实caption原节点包入h1并继承原font/零margin，保留caption原语义、全部文本及视觉几何；同一page.pdf的XLSX选项启用tagged:true/outline:true。每个原表名自然成为顶层PDF书签并指向该表。DOCX/PPTX不启用该新行为。XLSX renderer提升xlsx-layout@5，当前04合同与现真实native正向断言同步；旧源/旧发布图/旧收据保持，不回写新目录。

验证：现native checker的PDF.js getOutline真实解码必须得到原八张表完整有序名称，每条目的真实destination解析到相应一基页码；保留原所有真实公式/图表/纸张契约。相同10891B原件用唯一候选renderer重导出，独立实际PDF读取核对三目录名/目标页与三页正文，原XLSX不变，PNGs本人查看而非像素断言。后台types和文档检查；重新启动独立真实Sol业务生成新文件，通过真实桌面目录点击/跨表目标/焦点及原件下载和正向业务checker验收。源目录文字保留作者原文，中英文控件沿用现reader语言，无新翻译源。风险是浏览器标题树识别、分页目标/标题样式或体积变化；实际生产原件和八表native测试验证后才宣称通过。不创建/运行UI自动化测试，不用HTML字符串或分数替代实际PDF与页面。

## 最终实现与验收结果

按方案只改唯一XLSX导出分支：caption原节点进入h1且继承字体/零margin，原浏览器导出启用tagged/outline，版本xlsx-layout@5；现native正向测试和04合同同步。相同原10891B XLSX候选生产renderer d45002/0，独立PDF读取d05abb/0确认三页全文与基线相同、真实表名目录分别指向1/2/3；候选三张源PNG已本人查看，未做像素或UI断言。原生八表生命周期原59158→e04a61/0，1pass/1目标外skip/967正向断言，236.78秒；PDF.js真实解码验证全部原表名顺序和逐项目的页，原公式/图表/纸张尺寸合同保持。后台types原33884→fba6cc/0。

新独立业务runtime43419、observer23808，55101/ui原生Chrome241807075启动，主会话ses_hiTpyXRXdhNmnjXKIvvN。现成凭据和完整目录预检独立有效/投影/实际精确Sol流；24请求全部HTTP200/EOF、23逻辑done，0物理失败/重试，只有预检及主会话两个Session、没有委派。自然目标complete后，原runtime43419→60288a/0、observer23808→d6919b/0，成对副本退役、源bytes保持。该业务92表/55文件2322976B、两会话25完整消息只冻结一次，与旧22请求业务分开保留。

独立业务checker原bed3dd/0验证真正10598B XLSX的六订单逐项金额/来源第3页，COUNTA和三个SUM跨表原生公式及实际缓存值为6/10091.27/2454.99/7636.28；原生column图的类别/数值缓存与真实A2:A7/G2:G7引用一致。其765279B正式PDF按三个真实表名产生目录/目标页；Excel及PDF分别通过页面下载为“异常订单复核 (1).xlsx”“异常订单复核-preview (1).pdf”，与正式source/preview URL逐字节一致，outputs原XLSX相同，输入PDF117915B保持。首次22请求业务相同checker62a916/0，仅目录为空是已证实能力缺口。

原生Chrome241807079本人实际点击目录：异常子集汇总到第2页、来源与口径说明到第3页、异常订单明细回第1页；三次页码/内容正确，目录项持焦，固定toolbar/目录保持可见，整页说明与明细/图表均已截图查看。展开控件一次CDP超时但新截图/AX确认动作已经执行，没有重复点击冒充成功。business-native-outline-summary-complete及-notes-fit-complete、-details-complete是完成画面；初次outline截图保留目录三项，不能用刚点击后旧画布当目标已画完。第三页Fit后点击首表XYZ目标保留实际59%且Fit checkbox为0，符合现目的地保留实际缩放并转数值intent的合同，无新缩放缺陷。已关闭全部owned tabs；没有修改用户Chrome/Gmail窗口或扩展权限。

本批纯导出产物结构及真实native正向契约改进，没有新增界面翻译键，也没有运行应用UI自动化。浏览器附件上传因扩展权限限制仍未验收；已授权的项目PDF读取、计算、图表/公式、正式交付和实际下载完整验收。没有以记录替代产品改进、没有改写旧交付PDF以伪装新目录；新文档检查、完整待推送范围、远端/用户改动及全历史保护结果随交付核对保存。
