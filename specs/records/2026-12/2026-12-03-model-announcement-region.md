# 原生模型播报区域名称本地化

## Recall

- 用户要求本人持续分批迭代到明确停止，无子agent/委派/新聊天/分支/工作树。精确openai/gpt-6.1-sol全流式及配对现有凭据/完整模型目录、不限请求已授权；本批复用已完成22次真实流原始模型，无需新模型调用或复制凭据。先根因影响/spec再改，真实native桌面截图本人复核、正向非UI检查、范围提交/上游普通merge/正常push原0/独立远端核对后继续。
- 上批a187788216908e50048403830a567625658ff085已正常push原81918→8831d3/0、独立32693→5c9207/0，HEAD/upstream/实际远端一致0/0、index空，原178状态与五索引保持。14文件92证据成员2210599B/ZIP1351023B。修复原生加载失败、13键提示/视角和FoV完整Reset，实际六部件模型3580B/故意截断20B下载全等。已明确库内通用Live announcements仍固定英文，本批承接此未结项，不重报已解决方向/缩放问题。
- 原业务root bcfUWw/runner-27008-rI17ES/model-assembly-business，ses_h5CywNTfJuhTrO1xmZ7x/prj_hRpzPY2Ukiw5aziYsdSW；原27819/71565退出0，22精确Sol流/19逻辑完成、92表41文件238746B/22完整消息冻结。安全链入口model-assembly-business/verify-originals.py；禁止重开/追加原任务或改DB/模型文件/trace。历史展示只复制DB，在当前Database.Path namespace内受控投影8资源/metadata，停后校验并退役再全源保护，不能重犯DB-only404或改变规范URL/projectID。
- 已读本机model-viewer4.3.1 src/template.ts/model-viewer-base.ts/features/controls.ts、实际lib/features/controls.js及.d.ts、唯一app adapter/locale effect、package.json/bun.lock现有23项patchedDependencies和07契约。全仓adapter只有Model3dArtifact调用；无其他产品shadowRoot选择器。安装模板role=region硬编码aria-label Live announcements，内部span#status接收原生真实视角消息；a11y13键只更新交互名/视角文本，未投影region名称。$statusElement已是库内部导出的受保护符号，产品host不应跨边界读它或添加Shadow DOM猜测选择器。
- 官方https://modelviewer.dev/docs/与实际4.3.1接口都无此region名称翻译键。已查官方https://bun.sh/docs/pm/cli/patch，现项目使用同一root patchedDependencies；标准bun patch保护全局缓存，提交patch/lock可复现安装。选择在现原生a11y API内补一个可选live-announcements键，由库内部为原生status父region设置aria-label；应用仅把当前字典值交给已有a11y setter。无影子live region/伪消息/替换控件/私有host访问/删除原生事件或英文文本匹配。
- 沿用computer-use/benchmark-debug-template。纯UI本地化，禁止任何UI自动化/DOM/组件/源码文案/快照/像素测试，不运行依赖包自带浏览器测试；安装包vendor测试不是本仓维护的测试，不扩成无关删除。代码/包类型/build/安装/包拓扑只为补充，AX名称和真实截图由本人阅读确认。没有调度、恢复、并发异常证据。

## 根因、影响与实施前方案

1. 先以已交付verified-ui启动无凭据基线，当前中文下真实打开成功模型、方向键产生当前中文视角消息，AX仍显示英文区域名；保存与该区域绑定截图/原生树，不写UI断言。若实际与已见线索不同先调整分析。
2. 原因是同一原生a11y配置缺少region名称投影，app13键已经生效，不能再靠重复传interaction-prompt修此label。影响全部唯一3D renderer内原生播报区域和其当前locale更新；作者alt、13键/真实消息、相机阅读、加载错误、附件/producer/所有权/schema/持久化/迁移/网络/LLM不变。无新语言面或双源。
3. 按现成熟patch面为锁定4.3.1准备安全依赖副本，仅修改实际ESM lib/features/controls.js、对应src/features/controls.ts及lib/features/controls.d.ts：可选翻译键和库内使用已有$statusElement定位其父region，收到该键时直接设置当前名称；保留原生无翻译调用者现模板行为，不引入新的fallback。产品不导入protected symbols或操作shadow DOM。应用现locale effect增加唯一键，两字典分别视角播报/Viewpoint announcements。按bun patch --commit固化唯一补丁/root package/lock，不手改全局缓存或fork另一renderer。
4. 类型、现i18n/renderer检查、Node正式构建、标准安装及包拓扑核对补丁实际生效；不更新包版本/其他依赖，若补丁工具出错先修工具链并重跑。准备前保全package/lock现原bytes，审查每个差异，保留所有用户无关状态。
5. 本人真实候选中文/英语区域名及自然方向键播报、成功模型旋转/完整复位、故障卡提示/原文下载；语言更新只走原生a11y，不重建viewer/相机。查看截图后确认，未覆盖的原生功能不冒充通过。两服务原句柄退出0/0模型，受控投影逐字校验退役及旧全链保护。
6. spec/证据三索引和07契约同步，当前docs检查；清晰提交/fresh fetch普通merge/全pending归属/正常push真实退出和独立远端、工作区用户byte核对后下一批。不授权Release/tag/PR或外部消息。

## 修改前实页确认

- 原59816/PID16124、51439/ui，3a2e91/0两公开payload和3580/20B原件均200/全等，0模型。Chrome241807430本人从真实侧栏打开原Work，展开成功模型、Tab/Right实际产生“从正前方查看”；操作提示当前中文，但原生tree region仍名Live announcements。baseline-native.ax.txt为完整真实native树，baseline-model原生截图本人查看其绑定模型/区域，未用DOM或源码断言替代。自有页已关闭。来源源码的硬编码区域名和缺失a11y投影与实页吻合，按已落盘方案修改唯一原生API。

- 基线原59816→1d3843/0，8个实际资源/metadata投影校验后退役，0模型。标准bun patch准备49fb23/0返回独立root node_modules副本，与overlay当前消费的.bun路径不同；不会直接改缓存或将未应用副本当成正式bundle。仅实际ESM运行文件/对应源码和声明三文件准备改动，后续标准commit安装后核对实际消费入口、补丁清单与真实功能，不将源码字节比较作功能门槛。本仓唯一路径为Vite消费module=lib/model-viewer.js，未使用package main的上游dist UMD；不引入另一路引用或声称未使用格式新增能力。

- 标准patch commit/install d78521/0，只新增root/lock同一补丁项，无包版本变动。初次私有核对c2b255/1用了不适用的可变源码逐字比较；d306c1人工审查实际差异为准备文本CRLF、Bun正常补丁输出LF（962/749/109行），三文件文本差异0。已删除该源码字节门槛，保留事实说明，不据行尾差异返工或伪称功能失败；实际安装回执/入口与原生页面行为才是验收。此前原始业务不可变附件/完整消息保全比较仍验证真实原身份，性质不同。随后类型/Node构建进行中，不能以此安装记录冒充UI通过。

## 正式候选与本人实际验收

- 类型原72726→8c7d1e/0、Node原71541→bd1e66/0后冻结candidate-ui；i18n/renderer/package-topology ae3d8e/0（3550键）。补丁无额外包版本升级，实际变更ESM/source/declaration三文件和同一root/lock补丁项。
- 原67382/PID38116、55219/ui，b5eb19/0两公开payload和原件200/完整原始相等、0模型。Chrome241807434本人打开实际六部件模型，native树区域名“视角播报”，Tab/Right自然出现“从正前方查看”；原作者alt和操作提示保持。切英语后同一区域为Viewpoint announcements，Left真实产生View from the front，逐次原生树和绑定截图保存并本人查看。没有给界面插入模拟播报或读取DOM作断言。
- 原生滚轮放大后Reset恢复六部件完整取景，candidate-reset-model本人看图确认；沿真实下载菜单获得assembly(1).glb，76a371/0完整3580B逐字等于真实原件，前一assembly.glb及损坏20B仍由旧链保全。恢复中文/系统主题，区域名恢复视角播报；损坏卡展开显示3D模型加载失败且Reset禁用，截图本人复核。首展开输入期间虚拟挂载重排按最新native树重新定位，没有将未展开状态算通过。
- 自有页均关闭；基线59816→1d3843/0、候选67382→a06bb8/0，各8资源/metadata验证后退役，0模型。完整旧DB、消息、文件/trace/项目Git和下载保护在退役后执行。未覆盖AR、全部12视角方向/动画/poster或独立GPU/网络故障，不扩大实机声明。

- 正常frozen-lockfile安装08892a/0检查1720 installs/2003 packages、无变化；无跳过脚本或hook。最终源保护原92494→4c4edf/0，两历史展示/8资源投影各退役、0模型、新3580B原下载及全部原业务22流/19逻辑、92表41文件/22消息和旧链保持。本批不再用可变源码字节门槛，所有功能结论来自已读原生树和实页。
