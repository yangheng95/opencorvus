# JPEG 原件图片复制能力调查

## Recall

用户要求本人持续按批次迭代至明确停止，不使用子 agent、委托、新 Codex 聊天、分支或工作树；现有成对凭据和完整模型目录、准确 openai/gpt-6.1-sol 的所有流式请求不限次数已授权。非简单修改须先完成根因/影响分析并落盘方案；真实桌面交互、逐图人工查看、聚焦正向功能检查、清晰提交、fresh fetch/普通 upstream merge/完整待推送集合审查/正常 hooks push 原进程退出码0/独立远端和原件核对后下一批。禁止 UI（User Interface，用户界面）自动化测试、DOM（Document Object Model，文档对象模型）/源码文案/组件/快照/Playwright 测试、截图基线和像素差异断言；不能用构建代替视觉。

前批3529b96f10894ed30b0aebeeec2bbcd734232658已交付：共享工具结果首次物化传原filename，不改已有首发receipt或显示别名。五文件56正向337断言，改动两文件原84946/edaf5f实际0；backend类型原7683/ecfb01实际0、docs/架构及正常push全部hooks/secret0。两自然PNG任务14/13消息、5行原字符串、数量10/金额10325分、真实卡、规范原名与104410B原件/复制/下载通过；6合格最终/7基线截图人工复核，另1菜单开场动画明确不计合格。413原66627/897e02与414原65849/e49edf实际0，31准确流全部200/EOF/readers settled/排空/临时成对凭据副本清理。680独立页关闭后两次inventory均无，用户其它页未动。

正常push原33082/36ad3b实际0，独立原12645/70d352实际0；远端/upstream/HEAD全部3529、0/0/index空、14文件、62安全ZIP原成员2730645B/ZIP2010234B/两JPG Git全bytes。58完整生产MessageStore快照+原空会话、118记忆、100原生下载、125canonical和本批12公共原文件/两项目Git保持。旧任务绝不seed/freeze/追加。完整Provider图片二进制wire未保留，不声称额外wire逐字节证明。既存匿名receipt保持，Tauri/移动端未视觉验收；408初次clipboard旧3根因未知，PNG复制通过不构成该问题根治。

用户工作区初始179行→180行因独立发布任务新增specs/artifacts/2026-12-02-release-0.1.58/README.md脏改，无移除，全部保留。前批推送前pending与14文件范围已通过，但状态必须与最初完全一致的断言因该并发新增失败；编排在检查工具结果前误启动push，随后在正常hooks阶段立即独立重查完整pending/精确范围/index和三个索引live bytes通过，正常push及独立远端0。该编排错误明确保留于私有回执，本批依赖步骤须严格先检查实际退出码，再调用依赖动作；不能以最后一条shell命令成功掩盖前面失败。不回滚其它任务状态、不因并发自然编辑冻结可变源码摘要。

新scratch为opencorvus-iteration-20261202-jpeg-image-copy，初始HEAD3529/index空/180状态行已保存。三个索引与Oct/Nov当前完整bytes已备份；只提交HEAD加本批一行，live用户内容不得覆盖。独立0.1.58发布仍另行进行，本批不发布/tag/Release或改版本。下一服务415只source已实际退出414；不重启用户进程。CUA（Computer Use Automation，桌面交互自动化）Chrome3有有效绑定，无open activity/takeover；压缩后先重读Recall和cua.rewriteDocumentation，闲置reset首调用只getBrowser3，然后nameSession。原生索引每次取最新，截图后再完整AX（Accessibility，无障碍）树再用索引；下载点击一次后查真实文件完整bytes。所有Python-X utf8，模型Python加-I；不以Bun启动Playwright，本批仅CUA。

## 已读现状与搜索

先通过rg --files定位src/components/ImagePreview.tsx、services/image-preview.ts、services/clipboard.ts及相关纯数据测试，随后读取实际路径。一次旧路径components/overlay/ImagePreview.tsx只读失败，已改用真实返回路径；不得继续猜路径。全仓搜索确认图片写入仅ImagePreview中的navigator.clipboard.write/ClipboardItem，通用copyText走唯一host native clipboard.writeText，职责不同，不新增图片writer或扩大文本剪贴板改造。

ImagePreview从canonical image-display获取带当前API（Application Programming Interface，应用程序接口）authority的object URL，原件下载另读完整规范资源。fetchPreviewImageBlob实际成功读取Blob后，仅接受image/png，其它媒体立即返回png_required本地化错误；copyPreviewImage始终构造image/png ClipboardItem并在读后/写后核对当前preview revision、source、generation和authority。图片实际解码/固有尺寸/错误也由同一host维护。旋转仅改变阅读CSS，既有合同明确不改变复制、原字节和下载语义。

07-panel840起声明raster image-display保留完整原bytes/尺寸，SVG（Scalable Vector Graphics，可缩放矢量图形）走唯一lossless WebP显示派生；原件不被派生覆盖。5265起合同规定预览读取/复制/下载退役和成功解码尺寸，所有当前调用者共用ImagePreviewHost。PNG字节复制已经真实验证；JPEG（Joint Photographic Experts Group，联合图像专家组格式）尚无本批真实基线，因此当前只调查能力限制，不能把它包装成已修复缺陷或改clipboard权限。

已读clipboard-single-writer.test.ts：调用真实copyText服务并记录host command/明确错误，纯数据正向合同，不是UI源码断言，保留且不为本批无目标运行。clipboard-api-key-prompt也是纯分类数据，image-preview-geometry是纯数字几何；本次检索未发现这些文件含UI自动化测试。若后续实际发现触及路径UI自动化须删除并记录影响，不运行。

权威资料已查：[W3C Clipboard API工作草案](https://www.w3.org/TR/clipboard-apis/)把image/png列为写入必需媒体，不能据此认定image/jpeg可直接写系统剪贴板；[WHATWG HTML Canvas现行标准](https://html.spec.whatwg.org/multipage/canvas.html#dom-canvas-toblob-dev)定义成熟Canvas位图PNG序列化及origin-clean要求。当前权威资料是能力设计依据，浏览器真实行为仍须本机实测，不以标准文本替代桌面验收。

## 调查计划与当前未知

1. 生成独立合成JPEG单据，模型只得到JPEG和不含答案README；生成SVG与预期数据留private scratch。本人先查看真实JPEG，长编号/小额小数/退款/零值可读后，415分别验证凭据、目标完整模型目录及准确流式模型。真实桌面从项目入口自然提交任务，禁止重用旧已冻结任务追加消息。
2. 模型独立读原件、核算并交付JSON/中文报告及真实media图片卡。本人展开JPEG原图和卡，写入/读回本人clipboard marker后实际点击Copy image，记录真实反馈和系统clipboard内容；原图下载完整bytes核对。若只是预期PNG来源限制，明确归类为常用JPEG复制能力缺口，不能误归因Provider、凭据或PNG writer。
3. baseline后在本spec补齐可观察现象/直接触发/数据控制流根因/旧路径原因、全部调用者/公共合同/数据/测试/文档/风险及最终实现，再决定产品修改。候选是沿唯一图片复制路径把已读、可解码显示图片准备为clipboard支持的PNG；PNG原来源需保持原bytes，JPEG复制是显示内容的PNG传输表示，不能改原JPEG/下载/存储身份。尚未确定实际代码，不先实施。
4. 若确认改进，保留现revision/generation/API authority和copy错误归属，所有产品文案接双语单一目录；不加host工具路由、并行配置、假成功、失败后绕行或兼容层。不改变schema15/附件URL/首次receipt/Task/Mission/Session调度。出现并发/恢复/终态异常立即横向共享机制审计，不能降级为模型偶发。
5. 正式验收须Node启动项目已有前端build、真实开发/ui页面、逐张截图本人复核，JPEG复制实际PNG原生payload、原尺寸/图中每条内容以及原JPEG下载、PNG原字节回归、英文与恢复中文。非UI改动才需要明确聚焦正向数据测试；不新增/运行UI自动化或像素差异断言，类型/build只补充证明。模型原始任务和新原件只冻结一次并加入58完整快照/118记忆/100下载/125canonical保护。
6. 交付按当前明确范围提交；fetch成功后普通upstream merge、merge实际0后完整pending与必要验证，通过后才push。必须join原push actual0并独立查远端/上游/HEAD0/0、index、原ZIP成员全bytes、用户indices和实际原任务数据，再下一批。当前所有候选能力风险和最终范围均待真实baseline证据，不提前宣称完成。
## 基线结论、完整根因与影响分析（产品修改前）

415原13115/pid32656/51743/ui source已退出414，成对凭据 usable/完整模型目录 projected/实际准确gpt-6.1-sol streaming分别通过。新prj_h0TqocJvCYV2E8J4iY9d/session ses_hUaKxuXiVsYEE2wBnuX4/Git469739e81accad673823ec56498ea5bf1690a3e0，只有合成JPEG189104B/1600×720和README1952B；SVG生成源/预期数据不在项目。本人先实际查看原JPEG 5df746，全部五行清晰，后由684真实项目入口Paste156/Send161自然提交。直接directory无session的自制深链不属于完整work链接，页面显示链接错误；改从实际侧边栏项目入口完成，不据该自制入口改产品。

准确Sol自然13消息/1用户/11完成工具（7Read/2Bash均0/1ApplyPatch/1publish），独立json/Decimal逐行原5字段/字符串/顺序、数量10/净6695分、退款-1.35/零数量均通过。JSON607B/报告2719B、两个一次解码相对链接、真实media@1/image卡art_g0Vca0daL00JJQSpuT2B、规范首发原名与原GET/image-display完整189104B通过。09ff09一次冻结13完整消息/两记忆/4canonical/6公共文件，禁止再次freeze或追加。684真实原图、Copy结果和自然内联卡共3截图本人查看；不把内联卡截图称为展开卡。

本人global原件预览marker JPEG-COPY-BASELINE-415先实际写入/读回，再原生菜单Copy image16；真实toast为“复制失败：需要 PNG 源图片”，clipboard仍text/plain本人marker。JPEG可完整解码/看五行/真实单次Download7全部189104B一致，故不是网络、权限、模型、原件损坏或图片加载故障。这是已明确声明的常用JPEG复制能力缺口，不伪称PNG writer出现随机缺陷。直接触发为fetchPreviewImageBlob在blob.type!==image/png时抛IMAGE_COPY_FORMAT_KEY；旧路径把“clipboard传输要求PNG”错误等同“输入原件必须PNG”，没有准备非PNG显示内容的PNG传输表示。只更改ClipboardItem标签为JPEG既不符合已声明传输也不能证明浏览器支持，禁止用此绕过。

全仓已查唯一函数/调用、IMAGE_COPY_FORMAT_KEY/png_required两语言键以及createImageBitmap/toBlob同语义实现（当前无重复）；所有图片操作由同一ImageActionItems向唯一copyPreviewImage绑定，header和context菜单共用。生产入口包括文件栏、聊天/草稿FilePart、InlineToolPart、MarkdownDocumentImages/Markdown图片及main委托触发、ZIP图片、浏览器和截图面板、媒体卡等；全部进入同一ImagePreviewHost而非特例旁路。services/clipboard.ts仅拥有文本host capability，不新增图片host命令或混改文本writer。历史11-12操作菜单只修键盘可达性，明确未改/未验实际剪贴板内容，故未覆盖该格式能力。

公开影响是显示图片复制时准备临时PNG，不是修改原件格式。PNG来源继续直接用原Blob，保持现已验完整编码字节；非PNG已取回的同一显示Blob由浏览器createImageBitmap读取，按其实际固有宽高用Canvas（画布）序列化image/png。默认from-image遵守图像方向，复制未应用CSS（Cascading Style Sheets，层叠样式表）阅读旋转/缩放；源带颜色配置时浏览器正常颜色转换属于传输表示，不能声称JPEG元数据或压缩字节等同PNG。canonical SVG显示原为服务WebP派生，该复制语义仍为显示内容；原JPEG/SVG等下载继续独立读取已验证规范原件。不能裁切、降低尺寸、把显示PNG回写source/store/metadata或为模型修改原图。

数据/schema15/附件URL/字节身份/首发receipt/媒体验证/工具/provider projection/config不变，无迁移或后端改动。Copy异步仍受现preview revision/source/generation/API authority归属控制：读取/转换全部结束后原ownsOperation检查才允许调用唯一clipboard writer；close/replacement/连接变更照原机制退役结果。新ImageBitmap在finally close，局部canvas不保留平行状态。非PNG解码、分配context或PNG编码失败返回单一本地化conversion_failed；源读取/加载/不可用/clipboard unavailable/blocked错误契约保持。没有调度/队列/唤醒/恢复/终态异常证据，原预览退役数据流已横读，若实际出现异常须立即共享横审。

风险包括高分辨率非PNG转换所需临时内存、浏览器解码/编码失败、不同宿主Clipboard API可用性和色彩/动画/EXIF（Exchangeable Image File Format，可交换图像文件格式）行为。保持实际尺寸，不添加硬编码降采样或失败后第二实现；失败明确反馈，不报成功。本批正式视觉准入为本机Chrome JPEG和PNG，其他图像格式、带EXIF旋转/动画/色彩配置和Tauri宿主列未验范围，不推广本机证据为所有客户端支持。

## 最终实施与验收方案（产品修改前）

四拟改文件Git diff空、完整source-before已保存：ImagePreview.tsx、en-US/zh-CN唯一目录和07-panel公开合同。沿现fetchPreviewImageBlob重命名为prepareImageCopyBlob，保留原读错映射和PNG直通，仅对非PNG使用唯一成熟createImageBitmap→实际width/height Canvas2D→toBlob(image/png)，finally释放bitmap。IMAGE_COPY_FORMAT_KEY及旧png_required唯一替换为conversion_failed，与两语文案同步删除旧键；不留兼容键/第二writer/转换fallback或新配置。旧旋转“copy identity”文字须明确为原显示内容的PNG传输与独立原件下载，避免把JPEG复制表示说成JPEG原编码字节。当前没有非UI产品改动，不新增任何UI或字符串/DOM/像素自动化测试；已有纯数字/文本writer测试未改，不无目标跑它们。

415已正常owner stop，原13115/cf2e8b实际0，15准确流全部排空/临时凭据清理；684 close后两次inventory无。先完成Node前端build、overlay typecheck和i18n/renderer/CSS/docs/架构，原进程join实际0；再416 source已退出415，actual served与最终产物全部bytes核对。416新独立JPEG项目同自然任务，不能修改415或旧任务。本人真实JPEG copy后读到image/png有效PNG/1600×720，用实际图片人工查看每行/数字，并可原生粘贴到隔离会话进行仅附图业务验收，模型实际收到的PNG作为当前新输入冻结，不能用伪造/隐藏消息或模型自述代替。原JPEG下载完整189104B、PNG既有原件复制完整104410B回归，菜单/成功/英文及恢复中文、读图JSON10/6695和规范原名逐图本人复核。没有UI像素差异断言。

预计4产品/架构+spec1+三indices+五artifact=13文件范围，依真实事实最终核对。58旧完整快照/118记忆/100下载/125canonical加本次13消息/两记忆/一下载/4canonical/6公共文件保持；新任务加入保护，不能重freeze历史。公开只显式allowlist合成原输入/公共输出/事实/截图，所有private会话/记忆/DB/auth/catalog/canonical留scratch。所有依赖动作先检查工具实际退出码，完成范围提交、fetch/普通合并/完整pending/正常push原exec0/独立远端与用户改动核对后下一批。
## 实施与最终真实验收

唯一准备函数已落地：PNG Blob直通，非PNG同一已读Blob经ImageBitmap→Canvas2D→image/png，按实际固有尺寸、不裁切/降采样/阅读旋转，finally关闭bitmap，现ownsOperation在准备结束后才发布到同一ClipboardItem writer。旧png_required键和format常量由唯一conversion_failed及两语文案替换，未加平行配置/host命令/原件写回。仅4产品/架构文件，无非UI产品改动；未新增、修改或运行UI自动化测试，也没有截图像素断言。原纯几何/文本writer测试未改，未无目标运行。

overlay类型原99284/16228e实际0；i18n/CSS/docs/架构原73678/b23697实际0（2locale/3525键），Node原4019/678296实际0（1m19s），renderer68d7ba实际0。416 actual served0db19d实际0，11931B文档、main-CoDhJwF4.js2701599B、共享JS97994B/共享CSS144112B/mainCSS610896B/PDF587211B/worker1008080B，以及en241657B/zh237154B完整bytes与最终Node产物精确一致；构建没有代替真实页面复核。

416原59832/pid30840/51503/ui source已退出415，成对凭据usable/完整catalog projected/实际准确gpt-6.1-sol streaming分别预检。新prj_hzAclJ9kRThdcGL8Y3FC/session ses_hqdpdtZ81LjJIHfgfWAB/Gitdd6594ab58545d466c3b50de3590955f2b3dc93a，688本人真实项目入口Paste154/Send161自然提交。14消息/1用户/12完成工具（8Read含一次目录/2Bash均0/1ApplyPatch/1publish）；全部五字段/字符串/顺序/金额逐项独立核对，数量10/净6695分。JSON787B/报告2644B/两相对链接、真实media卡art_g0Vca2aEG00M77iufi1F、规范原名/原GET和display完整189104B通过。ae3ab8一次冻结，不重freeze旧任务。

本人688全图中文JPEG先写读marker JPEG-COPY-FINAL-416，再原生Copy image3；真实“已复制”反馈截图，实际clipboard image/png446711B，1600×720。691另一个无源表项目prj_hHvX7RfAekj1MYEk6EYM/Gite3c326ca8e37e72b2e3a85250bd4111ac37add82，本人Control+V原生粘贴实际产生clipboard.png，原生预览完整五行逐项人工复核；没有从文件重新构造粘贴图片。随后真实Paste文本/Send166请求仅根据本条附图回复JSON。ses_hgzwt9D3ANNCoxz7spL3自然3消息/1用户/1完成Read，只读取该真实上传PNG规范URL，模型准确Sol；独立逐字段/Decimal核对全部五行和10/6695正确。用户FilePart/source/reference/Read真实PNG446711B与实际clipboard输出全部bytes完全一致。401c09一次冻结，原件图片截图与完整JSON结果本人实际查看。

paste checker首次错误地把工作README与Git规范化后的blob要求全bytes相等而失败774096；实际初始live188B/1CRLF、Git187B/1LF，Git diff本来为空，模型只Read附图无文件writer。移除该不适用的行尾一致性假设，以创建前已声明的原README完整字节核对后重跑原checker401c09通过；没有改写README、Git或已接受模型结果。私有apply_patch首次对同一helper同时delete/add被工具拒绝，未产生文件操作；改用精确覆盖自己生成的scratch脚本，实际原checker通过，没有绕过产品验收。

688原生JPEG Download7一次得到“单据 #21 [JPEG]+%20 (1).jpg”，完整189104B与原件相同。切英文后marker JPEG-COPY-EN-416实写读再Copy image417，实际PNG446711B完整等于中文复制；英文截图展示完整图和界面，本图未捕获瞬时Copied文字，不能冒称截图含成功反馈。694只读打开旧414已冻结PNG任务，未追加消息，marker PNG-REGRESSION-416后原生Copy image3，clipboard image/png全部104410B与原PNG完整bytes精确一致；截图为英文菜单与原图，不宣称截图含瞬时Copied。最后恢复简体中文，真实JPEG JSON弹窗末条/退款/零值/10与6695、粘贴任务实际三消息JSON结果均截图本人查看。

本批3基线/7合格最终/2过渡截图共12：两过渡分别为预览尚未绘出的composer与JSON滚动尚未落到总额，明确不计合格，由另张本人查看的稳定截图替代。没有用静态文本、图像文件存在或console/build代替视觉。684/688/691/694全部本人页面close后两独立inventory均无，用户页未动；当前无open activity/takeover。

415原13115/cf2e8b实际0（15准确流），416原59832/81cffd实际0（19准确流），34全部200/EOF/readers settled/排空/成对凭据副本清理passed。61完整生产MessageStore快照+原空会话（1d5bae实际0）、124记忆/102原生下载/135canonical/本批15公共文件和三个Git（原73733/f9e268实际0）全部保护通过。没有再freeze旧任务或对历史metadata追认改名。

准入范围是本机桌面Chrome的JPEG/PNG及真实粘贴识图；其它浏览器/Tauri/移动端/其它非PNG格式/EXIF方向/动画/嵌入色彩配置未视觉准入。PNG复制表示不是JPEG压缩字节或元数据；原件下载保持完整。完整Provider图片wire请求体未保留，不额外声称逐字节wire；原408初次clipboard旧3根因仍未知，本批不声称该事故已根治。公开证据仅显式allowlist合成原输入/真实公共输出/事实/逐张复核截图，所有private消息/记忆/DB/auth/catalog/canonical留scratch。准备范围13文件提交；正式push与独立远端回执保存本轮scratch，通过后立即下一批。
