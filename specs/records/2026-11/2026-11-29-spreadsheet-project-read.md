# 读取项目中的已有电子表格

## Recall

- 用户要求本人持续按批次调查、先分析并落盘、实施有证据的真实改进、聚焦正向检查、真实桌面页面交互与截图人工复核、真实 GPT-6.1 Sol 流式任务、范围提交及最新上游普通合并后正常推送，直到明确停止。不使用子 agent、额外聊天、分支、工作树、Release（版本发布）、tag（标签）或 PR（拉取请求）。已授权现有 Provider（模型提供方）凭据、完整模型目录及不限次数的精确 openai/gpt-6.1-sol 请求。
- 上批 7c67349971e82c0a3a6fc68c43a1888e35c5cea0 已交付。原推送 65547 实际加入退出 0，独立收据证明远端/上游/HEAD 一致、0/0、暂存为空和原 177 项差异保持。只修复 XLSX（Excel 工作簿）预览 TAB（Tabulation，制表符）间距及唯一布局身份；原 LF（Line Feed，换行）、前后空格与源单元格保存原本正确，不重复旧修复。run227/228 均已退出 0、自有页面/成对凭据已退役，30 精确流到 EOF（End of File，流结束）。
- 已读当前 04-extensions、read.ts/read.txt、execution-files.ts、work-artifact.ts、office-document.ts 的 inspect 与唯一原生单元格读取、work-artifacts 技能及上批 Recall/交付收据。全仓相关搜索表明：通用 read 只将图像/PDF（Portable Document Format，便携文档格式）作为二进制附件，其他二进制返回明确错误；其公开说明要求专用工具或已安装程序。正式 inspect 只接受规范附件 source_url，读取相同原生 rows/cells；新文件作者不声明修改既有文件。尚未证明真实“读取本项目已有 XLSX”是否可完成，不能仅凭二进制错误认定缺陷。
- 延续 benchmark-debug-template 与 computer-use 技能，本批 scratch 为 opencorvus-iteration-20261129-spreadsheet-project-read，继承已退役 run228。凭据/模型目录、全库、原保护行与私有配置均不入仓。三个脏索引只增加本批链接，其余原差异及十月索引保持。

## 实施前调查、影响与未知

- 候选真实需求：读取项目中已存在的原生 XLSX，准确说明工作表、原记录、备注原文、前导零身份及底部公式/数值。原有文件应完整保留。输入采用上批真实已交付 4973B 原件的独立自有项目副本，先证明目标不存在，复制后逐字节确认身份；原始源与全部旧输入保持。
- 已知数据流是本地项目路径经普通文件工具读取；结构化 inspect 从本项目规范 Attachment Store（附件存储）读取不可变原件，再运行受管 OfficeCLI 1.0.158 的包检查、text view 和同一 typed get（类型化读取）。本地项目路径到规范来源的能力是否已存在、模型是否能直接使用、是否需要受限工具契约扩展仍未知。不得通过人工提供正确答案、隐藏规范链接或宿主路由使任务假通过。
- 旧工作聚焦新作者和规范附件审阅，没有证明项目内已有 Office 文件的读取入口。影响面待核对：普通 read/路径授权、Task（任务）与 Work（工作会话）的 executionFiles、附件创建/来源与模型文件投影、正式 inspect schema（结构定义）及所有调用、共享原生只读流程、技能与当前架构、正向后端测试、真实界面工具结果与引用。没有修改既有文件、任意公式执行、脚本作者或新增格式的授权需求；本批不扩大到编辑、宏、外部链接或其他格式写入。
- 当前无调度、队列、恢复、终态异常证据。出现时立即按共享机制横审全部生产入口、Task/Mission（任务组）/Session（会话）轮次、正常/终态、重试/重启、串并行与项目隔离。数据格式、迁移、配置、交付及运行时变更是否需要，以实际根因为准，不提前排除。

## 真实验收及实施顺序

1. 先保护三项目当前五类持久行、原 23 文件/Git、两个完成任务及 23 引用/59B 原 CSV（Comma-Separated Values，逗号分隔值）、全部既有公开产物、九输入/三代码、四包锁及 177 项原差异。自有项目 XLSX 副本唯一创建，登记真实路径、字节和原不存在事实。
2. 成对复制既有凭据与 models.json，启动普通开发 /ui，分别验证凭据可用、目录投影目标模型及实际精确流式请求。180 秒真实无活动超时，所有读取器结算且原 exec（命令执行）句柄实际加入后再关闭。本人通过原生桌面新会话选择北仓及目标模型，发起自然只读请求，不给正确值/规范附件链接/工具步骤；允许模型使用其已正式具备的读取能力。
3. 保存真实输入/工具输出/最终结果和绑定该会话的截图，本人审阅。若任务成功，不制造缺陷；如失败，分别确认模型选择、公共工具契约、路径与权限、规范来源转换、受管原生读取及真实结果投影，并完成根因/影响分析后才改产品。复用唯一实现和成熟原语，不增加后备路径、兼容协议、平行读取器或主机工具选择门。
4. 修改非界面契约必须有聚焦正向后端测试及受管原生真实 checker（检查器）；禁止 UI（User Interface，用户界面）自动化。重新执行同一真实模型任务，通过真实工具输出证明来源/类型/公式/数值及原文件字节保持，页面截图本人复核。若涉及原生预览，全部真实图另行人工查看。
5. 保护核对、退役自有服务/页面/成对凭据，精确移除经初始不存在、父路径及创建字节共同确认的自有输入，证据保留。范围提交、fresh fetch（重新获取远端）与普通上游合并、完整待推集合检查、必要验证、正常推送原句柄实际退出及独立远端/索引/差异核对后进入下一批。

## 实施前真实基线与确定方案

- run229 在普通开发 http://127.0.0.1:55201/ui/，凭据可用、完整模型目录投影及精确流式模型均通过。原生桌面 tab241805832 创建真实 ses_hmVJ125VAFWj40odMk0l，7 消息/stop、5 工具均完成：skill、glob、security 技能、capability_search、bash。模型明确说明正式 inspect 不接受本地路径，遂只读 Python 标准库解析 ZIP（压缩包）/XML（Extensible Markup Language，可扩展标记语言），正确读出四记录原文、文本编号、原生公式及保存的 4/12.45。4973B 输入字节保持；本人已看提交及最终桌面截图。不是业务失败、二进制数据损坏或公式计算缺陷。
- 功能缺口的直接触发是用户只给本地路径。数据流根因是普通 read 已持有经过目录授权和 executionFiles 的精确字节，却仅为图像/PDF返回附件；正式 Office inspect 只有规范 source_url，现有 write 仅提供规范附件到新本地文件的反向保存。两者之间没有公开的本地 Office 原件快照入口，模型只能临时重新解析原件。旧新作者合同有意限制原生运行时入口为规范附件，该限制继续保留；不能直接让原生工具接受未经普通文件权限检查的本地路径。
- 实施选择：扩展唯一普通 read，在 MIME（Multipurpose Internet Mail Extensions，媒体类型）匹配现有 profile registry（三格式唯一目录）时，先按 profile.inputBytes 检查 stat 大小、读取后再核对实际字节上限，通过既有 AttachmentStore.write 保存当前执行权限所属项目的精确字节，输出 source 规范引用和 profile。结果明确只是原件快照、尚未解码，metadata 仍为既有 readType=binary/0行；source-file 引用继续指向实际本地路径。不得把 Office 字节作为 Provider 不支持的媒体 FilePart 发送，也不得自动调用/隐藏专业工具、设置工具白名单或主机路由；模型依据真实输出自行调用既有 inspect。
- 定义/调用/同语义影响已核对：read 参数无变化，目录授权、附件路径解析、Task 与 Work 的 executionFiles 不变；AttachmentStore.write 为唯一规范附件事实来源，writeFromPath 直接 host 读取因此本路径不使用；三格式 MIME 与上限来自现有 registry，不重复硬编码；现有 attachment HTTP（Hypertext Transfer Protocol，超文本传输协议）头也从同一目录投影。正式 inspect/author/validate/deliver schema 与修订 @9 不变、原生只读解析及安全包检查不变。更新 read.txt、work-artifacts 技能/安全参考及生成 payload、04 架构；没有数据库结构/持久格式迁移、配置、运行时版本、调度/队列或终态改动。
- 正向后端检查覆盖三种正式 MIME 的精确快照/项目/文件名/类型/来源、修改本地文件后旧快照身份和新快照字节、明确超限错误。快照测试只证明字节转存，不能冒充 Office 内容验收。另以同一真实 4973B 项目文件经真实 read→规范来源→现有原生 inspect 证明四条完整值、类型、公式/数值；重跑同一真实 Sol 请求，人工看对应桌面，确认它可直接使用正式流程完成核对。当前有两个能力面才采用既有 profile 目录，不增加不必要 helper 或新配置。
- 风险及交付边界：快照会增加普通附件存储，与图片读取相同按现有项目回收规则管理；只复制原字节，不宣称包安全/解码/原生验收成功，后续 inspect 才执行其已有安全合同。初次 stat 与读取后同时检查上限，取消在读取前/存储前核对。已有同内容附件元数据沿现有存储合同保持，文件展示名依本次引用原名。不改变规范工具安全边界，不支持 Office 宏格式/旧二进制格式或已有文件修改。

## 已实施、真实验证与人工复核

- 唯一 read.ts 增加三格式规范来源快照，MIME/大小上限直接投影现有 registry，路径授权与 Task/Work 文件读取保持原实现；来源 filename 使用本地原件 basename（基础文件名），界面 source-file 仍为原相对路径，规范附件读取保留原展示名。返回原 source/profile 与 binary 事实，不产生不支持的 Provider FilePart（媒体文件消息）。read.txt、主技能/安全参考及生成 payload、04 架构同步，四个专业工具/修订 @9 没有改动。
- 聚焦正向命令在 packages/opencorvus 执行 `bun test ./test/read-office-source.test.ts ./test/read-attachment-source.test.ts ./test/read-tool-error-contract.test.ts`，原 59792 实际加入退出 0，12 项/99 断言。三格式 opaque（不解码的）字节快照、精确文件名/来源、原件更新后的新旧快照、80MiB（Mebibyte，二进制兆字节）明确超限及原读取错误合同通过；这部分不声称验证原生内容。首次在 package 目录用仓库相对路径运行技能生成器报找不到模块，已改回根目录重跑成功，未以工具失败跳过生成。
- 类型检查原 61799 实际退出 0；`docs:check` 354 操作/26 组、`check:architecture-index` 20 当前文档通过。`git diff --check` 通过。prettier（格式化工具）造成 read.ts 的四处无关排版变化已精确移除，最终仅保留本批能力增量。
- 真实受管原生 `OPENCORVUS_WORK_ARTIFACT_PACKAGE_ROOT=<原受管五文件目录>`、`OPENCORVUS_WORK_ARTIFACT_PROFILE=office.spreadsheet@1`、`OPENCORVUS_WORK_ARTIFACT_REVIEW_DIR=<本批 native-review>`，执行 `bun test ./test/work-artifact/office-native-lifecycle.test.ts --test-name-pattern 'office.spreadsheet@1'`，原 51518 实际加入退出 0；105.14 秒/60 断言/8 表/21 跨表持久缓存。新增真实本地工作簿→read 快照→同一 inspect 的内容全等与原件字节核对；原作者/验证/审阅收据/交付链保持通过。本人逐张看完八张 PNG（Portable Network Graphics，图像格式），汇总、明细、类型/多行、金额及条件匹配均可读。
- 候选 run230 普通开发 http://127.0.0.1:50767/ui/，新原生桌面 tab241805836 创建 ses_hmnkHE3K1AEMMkhbzNxr；同一自然请求，6 消息/stop、4 工具均完成：主技能、安全参考、read、work_artifact_inspect。模型自行接上正式工具，没有人工提供规范链接或答案。read 返回 current-project 原 4973B 快照，inspect 经真实原生引擎返回全部 cells/rows；成熟 openpyxl（工作簿读取库）独立核对四记录的完整原文/字符串编号/数字格式、B6=COUNTA(A2:A5) 的 4、C7=SUM(C2:C5) 的 12.45，公式身份/原生 computedValue/cachedValue 一致。最终回答四个 JSON（JavaScript Object Notation，数据表示格式）备注串逐一解码后与原单元格全等。本人已看候选提交、原记录、完整备注与底部公式及展开工具链截图；连同基线两图，共六张真实桌面截图。
- 基线通过自定义只读脚本，候选通过现有正式原生检查入口；这是可用能力补齐，不把基线描述为失败。DOCX/PPTX 本批覆盖字节快照，未另做其原生内容真实任务。没有执行 Microsoft Excel 客户端编辑/重算，没有新业务文件生成、交付或下载验收，不能据此宣称这些行为通过。未改 UI 源码、未新增/修改/运行 UI 自动化。
- 保护核对通过：三项目 5450 旧行、23 原文件/Git、84 旧公开产物（含六电子表格）、九旧业务输入/三代码、两个完成 Task/23 引用/59B 原 CSV 保持，SQLite（关系数据库）完整性正常。记忆从 65 经正常整理推进到 67 idle（空闲）、0 pending（待处理）、0 dropped（丢弃）；整理中状态已实际收敛，无队列或终态异常。四包锁、应用 0.1.56、schema15 和 OfficeCLI1.0.158 五文件保持。
- 原基线 47016、候选 70571 均实际加入退出 0；9+8=17 次精确 GPT-6.1 Sol HTTP200 流均 EOF，全部读取器结算，成对 auth/models 复制件均删除，两个监听及自有页退役。4973B 自有项目输入经初始不存在、解析父目录及真实创建字节三重证明后移除，证据原件保留。首次 scratch 停止标记误写为 .stop，核对现有启动器后改用真实 -stop，随后才确认原句柄退出，不把请求停止当作已退出。
- [本批证据](../../artifacts/2026-11-29-spreadsheet-project-read/README.md)：四张精选桌面、八张原生页及七份事实独立可看，全部六桌面、原始源文件/规范输出/原生资格/聚焦检查与 checker 合并在白名单 ZIP，36 项/1,102,412B，每项与本批原始字节对应。未归档凭据/模型目录、全库、保护行、私有配置、完整模型请求或不透明推理。
