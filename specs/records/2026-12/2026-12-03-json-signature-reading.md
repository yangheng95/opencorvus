# 含 UTF-8 签名的 JSON 正式交付阅读

## Recall

- 用户要求本人持续迭代到明确停止，无Codex子agent/新聊天/分支/工作树；成对现有凭据及完整目录、精确openai/gpt-6.1-sol不限流式请求已授权。先分析/落盘spec，再有证据修复或功能；真实桌面/逐图人工复核，聚焦正向非UI测试，范围commit/fresh fetch普通merge/完整pending审查/正常push原join0/独立核对后继续。不运行/编写UI自动化。只操作自有隔离服务/页面，用户原171删除/5索引/2目录178状态保持。
- 前批726b121cb957806785959ff7614b11630140116a已正常提交推送：fetch7f94fc/merge1003a3/prePush ee6bbe，原push68313→05b13f/0，独立492d1f/0本地/upstream/实际远端0/0、index空、用户178行/五索引/ZIP原成员保持。文件局部ErrorBoundary已真实修复坏JSON退休整个快照列表的问题，3下载原字节相等，103Sol200/EOF/101逻辑done，5session95完整消息/92表74文件保护25366c/0。前批源原件/任务已冻结，禁止重开或追加。
- 已读json-artifact.ts/json-artifact.test.ts路径、ConversationArtifactInspector唯一jsonArtifactTree调用/两renderer owner、conversation-artifact完整UTF8/ignoreBOM读者、TaskArtifactMediaTypeSchema与artifact-catalog/route读路径、delimited-text-table及其纯数据测试、07-panel 4255起文本/原下载合同、前declared-charset原件完整决策。CSV表格已保留多行与精确排序，不据已有测试/猜测制造新缺陷；Task资源媒体显式不带参数，inline合同固定UTF8，不能把普通附件已有声明charset能力套进Task schema。本批不扩展媒体schema或改变text字节协议。
- 当前唯一JSON树投影JSON.parse(source)，完整reader按契约保留开头U+FEFF；疑似BOM（Byte Order Mark，字节顺序标记）JSON不能阅读，尚未本人实页确认。RFC8259 §8.1 https://www.rfc-editor.org/rfc/rfc8259.html#section-8.1 已查权威原文：发送者不能添加BOM，但接收parser可以忽略开头BOM以提高互操作；这是允许扩展的能力，不声称RFC强制所有parser接受。JSON字符串内真实U+FEFF、原source和下载必须保持。
- 使用既已读computer-use与benchmark-debug-template，本人全部调查实现复核；产品内正式Task是被验收的实际能力，限定一个实现执行者、不再委派，不是Codex分工。近期几次rg猜测路径/PowerShell通配失败已明确排除为本地搜索错误；后续先rg --files再用精确路径。

## 实施前调查与验收方案

1. 新独立项目创建UTF8+BOM/CRLF JSON原输入，包含嵌套对象/数组、中文、精确小数字符串、false/null/空串和字符串内部字面U+FEFF。独立Python json.loads原bytes取得真实预期，所有输入留原bytes。配对复制auth/models并分别预检credential/catalog/actual exact streaming，不暴露内容。
2. 本人从真实页面发起一个正式Task：实际Python校验原输入、逐字复制outputs/config.json、记录真实脚本和报告，正式发布JSON与报告两资源，不为绕过阅读改成无BOM副本。自然Task完成/完整流终态和实际bytes/资源manifest核对；若有任何调度/恢复/终态异常，立即共享机制横向审计，不用模型自述/单例通过降级。
3. 本人真实Task入口预览JSON/来源快照，明确观察成功或原parser诊断；截图人工审。若基线成功不修改；若确认为格式签名能力缺失，修改前补全全部现象/触发/数据控制流/旧路径/定义调用同义历史/契约数据测试文档交付风险。预期唯一方案仅格式投影识别一个起始签名，再调用同一个JSON.parse，绝不trim/删除字符串内字符，不改原reader/download或提供后备原文。
4. 纯数据转换正向测试验证BOM后对象/数组/scalar和嵌入U+FEFF的明确树输出及原error契约；不保留负向断言，不新增UI测试。真实Task源一次冻结全部表/文件/完整消息/trace/Git；候选0模型/无凭据完成DB复制，实际同正式资源和原bytes，真实桌面双语键盘/展开查找/下载、截图本人审。
5. 相应类型/Node正式构建/renderer/CSS/文档仅补充，三索引仅本批行入index，用户五索引原bytes保留；全部聚焦原件保护、原service joins、范围提交/普通上游merge/正常push/远端独立核对后下一批。不升级版本/Release/tag/PR。

## 实际任务进行中证据（尚未改产品）

- 45b45b/0新合成输入480B，EF BB BF/CRLF，独立Python json.loads(raw)得到完整预期。原runtime45829/PID41968，50769/ui绑定上批726b候选包；observer69776独立观察。275b47原预检credential usable/catalog projected/实际gpt-6.1-sol streaming分别通过。新Work ses_hbAGw43rnuCaMG5rhXBU、project prj_hwHZHjzafeQ3ucXFyROg，Task tsk_g00VcgyZv300N6zO9q8P，尚active不提前称完成。
- 本人Chrome492最初仅sessionID的手写URL缺少现DeepLink的sessionKind/directory/experience，页面明确无法打开链接；使用原侧边栏Work正常进入后，原生输入并发送一次，地址实际补全全部owner参数。与历史JSONLines Recall同一已知验收URL构造错误，不当产品回归；后续保存实际完整URL，不再猜构造。
- 762c5f实际artifact_read错误是同batch把一个ref同窗口同时inline及materialized_file重复提交，明确tool-input-invalid：“Each exact Artifact byte window must appear once per batch”。随后40e720/dae670显示模型自然调整并完成真实读取/命令0；保留原错误，不修改schema/host校验或归咎调度。Task仍进行中、outputs尚无，未冻结/验UI或改JSON投影。

## 已证实根因、影响与最终实施方案（修改产品前）

- Task自然completed，最终snapshot abce5ffc-e890-5785-ac04-e27be0404012，实际正式两个资源config.json480B/verification.md4142B。25f42d/0真实HTTP200回读全部原bytes，与源输入和工作区一致。86ff2d/0当前生产TaskArtifactSnapshotManifestSchema/TaskArtifactRefSchema验证两资源；此前2f6aa8误运行上批checker，不能证明本批，16fdf2/0确认上批收据仍等于已归档原成员。
- 实际脚本json.loads(raw_bytes)精确验证15叶值/类型、Decimal28.25、23CRLF、开头EFBBBF和内部U+FEFF。裸入口重写报告会丢失父进程实测退出码，父Work自然把checks改为run_verification包装入口，同一实现者重验并生成最终快照。原不可变声明不能原地改，模型实际发布明确supersedes原声明的最终envelope；manage_task以最终资源声明完成，真实页面只显示两文件，旧记录保留历史。没有修改仓库产品来绕过完成，所有历史/两轮执行和实际错误均保留。另一错误读取了不属于所选dispatch causal范围的旧Bash Part（TaskEvidenceSourceError），后续自然纠正成功；artifact_select跨session ref解析错误也通过本session真实search/read/select纠正。无调度/唤醒/恢复/终态机制异常证据。
- 本人Chrome492在50769/ui实际完成Task两文件交付卡点击config.json，局部Feedback报SyntaxError: Unexpected token U+FEFF，无法生成树；Task/另一报告入口仍可用。baseline-json-signature-error.jpg是展开details中间帧，不用作完整诊断；settled.jpg和原native AX已本人查看，实际JSON.parse调用栈和首字符一致。正式资源不是无效JSON语法样本：Python原bytes接受，移除仅开头编码签名后的JSON符合现JSON grammar；RFC允许接收端忽略该签名，所以本批是已证实阅读能力扩展，不声称严格JSON.parse违反标准。
- 数据流：原immutable resource→后端utf8Chunk(ignoreBOM:true)→原HTTP分片→overlay一个fatal streaming UTF8(ignoreBOM:true)→完整含首U+FEFF的text→唯一jsonArtifactTree直接JSON.parse→局部错误。两个reader正确保全原件；旧实现未处理格式层起始签名，前批局部边界只隔离失败，不扩JSON解析。不能改reader默认BOM行为而影响所有格式、源码定位/byte counts/下载，也不能用trim把非起始或多重字符静默去掉。
- 已全仓检索唯一jsonArtifactTree定义/一个生产调用、现14纯数据case、delimitedArtifactTable同义的单个起始U+FEFF处理、Task media normalized无参数/资源模型契约、JSONLines历史原文入口、07-panel原字节/文字/导出合同。JSONLines不调用此服务、不扩其格式解析；snapshot manifest JSON由生产host产生规范JSON、不走此服务、无需改。原文件字符串内U+FEFF键/值合法，必须保持真实数据。
- 唯一实现只将jsonArtifactTree传给现JSON.parse的字符串改为source.startsWith(U+FEFF)?source.slice(1):source；不新增parser/编码推断/fallback/并行状态，不trim/改原content.text/Blob/导出/reader。仅源服务、其纯数据正向测试、07-panel契约与本批证据/spec/三索引。API/配置/翻译/CSS/Provider/Task状态/持久格式不变，无迁移/清库/版本升级。风险为把第二签名或错误JSON误吞，聚焦明确SyntaxError类型合同验证；大数/递归深度既有JSON.parse能力不在本批扩大。
- 先加入正向明确树输出：带签名对象（含U+FEFF键/值、false/null/0/空串）、数组和各scalar root；单/双签名后真实格式错误为SyntaxError。运行当前非UI runner精确json-artifact.test.ts，先记录旧代码失败再一行实施后重跑。现测试纯树数据，无DOM/组件/源码文案/快照/截图测试，不增加UI自动化。
- 原业务全部Session终态/流排空后先observer join0/health200再业务join0，成对副本退役并一次冻结全表/根文件/生产完整消息/trace/Git。候选0模型/无凭据只读完成DB和真实资源，用正式Node独占bundle做相同Task config树、键盘/检索0 false null/内部字符、来源快照报告/返回、双语及原生原件下载，所有截图本人审；类型/构建/CSS/renderer只补充。私有独立副本复跑真实CLI，不追加/覆盖原报告或冻结历史。全部保护/文档/索引/提交同步流程完成再下一批。

## 实施与实际验收

- 一行唯一JSON投影改动落地，保留原source传递与所有导出。8个新增纯数据case与原14case合计22：旧实现b3f8d9/1为16pass/6fail（六个有效签名用例失败）；修改后1568f8/0为22pass/22断言。单/双签名后错误JSON返回明确SyntaxError类型，literal U+FEFF键和值、数组位置和scalar类型的明确正向树输出均保持。无UI测试。
- 类型80937→7bf3d8/0；正式Node独占outDir构建6453→b8fc8c/0（1m2s），renderer575dac/0，CSS4ec51c/0（9577引用，输出明确静态检查不覆盖selector继承）。候选93597/PID37680、63659/ui绑定该candidate-ui，无凭据/模型目录，148569/0两HTTP200完整bytes/完整completed Task JSON等于原件。预览黄色模型不可用提示是候选故意无凭据状态，不发起模型请求。
- 本人新Chrome498正常Task入口，键盘Return打开config原件为19节点；展开[0]可见SYN-0101/华东水泵/quantity0/enabled false/inspection null/原金额字符串21.10，空串及literalSignature原内容可读。查“保留字符串内容”2节点。来源快照两资源，读实际报告再Return切config保持同查询，均已截图人工查看。报告只复核首部与切换，不称全篇视觉验收；其窄快照视图长行右沿为后续布局调查线索，尚未定根因，本批不扩为无分析CSS改动。
- 英文深色false查询4节点/原布尔false和ancestor，完整工作区settled截图已看；最后恢复中文/系统/100%。输入后旧Expand索引429之前的228失效，native明确stale，随新AX重定位而非重复盲点。baseline-error、报告首次渲染中、英文工作区展开的首次截图各是过渡帧，均保留但以各settled图为相应完整通过依据。无DOM/截图自动断言。
- 真正原生下载config.json480B与verification(1).md4142B，全部等于正式快照/原工作区，config首EFBBBF/全部23CRLF/内部第二U+FEFF保持。签名不可见字符的完整保全由原bytes与纯数据契约证明，不以截图看不见某个字符当证据。两个临时页492/498均本人关闭。
- 私有单独工作副本cee73d/0实际运行run_verification.py（子进程python verify_config.py）两个实际返回码0；精确Python类型/Decimal28.25/原480B和两个签名/原正式4142B报告保持。新运行cwd/timestamps属真实新执行，不要求其报告冒充原报告，也没有覆盖源项目或原冻结证据。
- 原observer69776→3571f6/0，随后16c6e9确认业务health200，原业务45829→56f77f/0。130准确Sol全HTTP200/stream/EOF，128逻辑活动全done，无transport失败/retry；配对副本退役、源auth/models bytes保持。一次冻结7c6c6f/0：92表/77文件1563197B；MessageStore2157c4/0五session118完整消息含空Task根。候选93597→3bd026/0且0模型；不重开/追加原任务。
- 完整保护原98219→fa8bec/0：全92表全部行Counter、77文件全bytes、生产MessageStore118完整消息、trace/Git、两下载及前726b全部历史源链保持。docs d49686/0（354操作/26组）、架构1c410c/0（20文档）、diff-check291a2f/0。安全包42成员、解压1402376B/压缩789385B及两独立截图；没有归档私有凭据/模型目录/DB/完整消息或原Provider trace。11文件范围，五用户索引原bytes加仅自己三行，后续原提交/同步/push/独立核对收据在scratch保留。
