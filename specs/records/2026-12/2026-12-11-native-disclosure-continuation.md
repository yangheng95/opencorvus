# 原生展开内容在续轮后的复核与误判更正

## Recall

用户要求持续独立按批次调查UI（User Interface，用户界面）、功能与缺陷，先根因和影响分析落盘，再有据实施、保持可见GUI（Graphical User Interface，图形用户界面）的真实Browser Use交互、原始截图人工复核、聚焦正向功能合同、授权准确GPT-6.1 Sol流式任务、清晰提交、普通上游合并与正常推送；不使用子agent、额外分支或工作树。上一批0ea4f103b8cb94113b489b7cedcc6da3ed0e7e5e已正常推送。本批起点3506dc3d061c779e3d5b5a11c7c67fbfc9ddf4ac（历史检索版本18）。171项原用户删除及所有无关工作区改动保留。旧35数据库源+1文件档案/2940规范消息永久只读，不重新启动、克隆、迁移或重复冻结旧运行，仅复用辅助代码和公开任务输入。

原调查触发来自上一批对10/11截图的“续轮后展开正文消失”描述；本批重新直接查看原始JPEG后确认描述错误：两图都显示完整JSON（JavaScript Object Notation，结构化数据格式）正文。该人工误判已撤回，不再把它作为产品缺陷。本批既有调查记录与实际运行保留，不为没有证据的问题添加补丁。

已读当前07-panel架构、上一批Recall及实际原图、Disclosure.tsx/disclosure.css全文、AssistantMessageFailure、CardParts逐Message Key、Section/GoalGroup及相关全局消息样式。全仓搜索原生details、Disclosure Root/Content、animated/open/defaultOpen/onOpenChange、::details-content、content-visibility及相关测试；完整清单私有落盘，共49 Root实例/32组件，涵盖消息、通知、附件、目标、侧聊、Diff、权限/设置、目录和压缩包。原HTML导出字符串为独立路径，不属于此Primitive（基础组件）。

检索并读取artifact-reading-state及conversation-ui-retention，确认其为展示记录/保留边界的纯数据合同，无DOM（Document Object Model，文档对象模型）、组件渲染或源码文案UI断言；本批未运行或修改。目标路径未发现应删除的UI自动化测试。本批没有新增、修改或运行UI自动化测试。

资料：[HTML原生details合同](https://html.spec.whatwg.org/multipage/interactive-elements.html#the-details-element)、[MDN details](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/details)、[CSS伪元素规范](https://github.com/w3c/csswg-drafts/blob/main/css-pseudo-4/Overview.bs)、[Chrome原子DOM移动说明](https://developer.chrome.com/blog/movebefore-api)。资料只说明浏览器合同和可能机制，没有证明本项目出现原生状态异常。

## 根因与影响分析

1. 复查对象：上一批原始10/11/12截图。10和11均从左花括号到右花括号完整呈现NamedError；12重新展开后同样可见。它们不支持“正文消失”或“关开后恢复”的判断。根因是人工读图及记录错误，不是已证明的产品错误。误判由前一条记录传入本批；已更正前批正文与本批Recall，保留原始ZIP字节并明确包内旧review文字已被更正。
2. 控制流调查：共享Root创建原生details，open来自open/defaultOpen，onToggle转发实际原生值，Trigger为summary，Content为div；只有animated=true开启::details-content动画。错误调用animated未设置。没有可观察证据支持动画、隐藏样式、重排或重建导致内容缺失，不能据静态代码猜测根因。
3. 新鲜实际证据：普通英文续轮、切简体中文、重载自有页面、展开原始诊断、键盘聚焦与原生复制、再次自然Send后，原始截图均可读。第二次完成图09因滚动位置仅显示JSON下段；手动滚动后10/11分别展示正文与完整底部。这是正常视口裁切，不能当成内容丢失。只读布局观测与原图绑定，open=true，伪元素可见、opacity=1、Root高288、pre高256、正文362字符；这些读数仅诊断，不充当视觉验收自动断言。
4. 影响面：撤回错误缺陷描述及相关后续补丁计划，更正两份spec并补充公开原图复核包。产品实现、公共接口、数据/模型协议、配置、权限、SDK（Software Development Kit，软件开发工具包）、API（Application Programming Interface，应用程序编程接口）、schema（结构）/迁移和版本均不改。没有产品代码修改，所以不新增或无目的运行后端测试，不宣称修复了产品故障。没有调度、队列、唤醒、恢复、并发或终态异常证据，不将正常压缩拒绝标为调度故障。
5. 范围界限：审查了共享调用清单，但本批实际页面仅覆盖错误详情的非动画原生展开、复制、语言切换和续轮；没有声称其余48实例、受控或动画展开通过视觉验收。由于不修改共享Primitive，无需为它们制造额外运行或补丁。

## 实际运行与验收

- 先使用Node官方构建当前界面，原32691/b5eb40实际退出0；真实项目开发模式/ui，未另启Vite服务。专用可见IAB先查看01-launcher后放行权限预检。现有auth与完整models目录成对绑定，分别证明凭据可用、模型已投影、实际gpt-6.1-sol且stream=true。没有输出凭据。
- 全新空源原66686：首用户公开要求保留PDF原件并严格回复ACK826，原生Send真实返回ACK826；真实summarize原42108/9ab2d3退出0，HTTP500、CompactionSummaryInvalidError/not_smaller、finish=stop、源47/摘要64，manual_summarize准确failed，规范首用户与错误原件保存。该语义拒绝不是传输失败，也不伪称成功摘要。
- 两次原生Send后续要求，分别真实返回“继续可用826”，最后idle。三次真实任务，9次准确Sol完成流、5项逻辑活动全部done；不合成消息、不改模型输出、不降低摘要校验。中文续轮前后两个原生Copy各447 UTF-8字节，与规范error.data.message加完整原始JSON逐字一致。独立真实API checker已通过：3用户的明确输入/回复、原首用户及错误全字段保持、项目HEAD/index/status与运行基线一致。
- 原始01至11 JPEG本人实际查看。当前与历史原图均保留原字节，不编辑/转换/拼图。只读观测首次访问受限环境navigator失败，移除无关环境字段后原页读取；工具诊断失败不归因产品。期间实际viewport由1344×1253变为918×893，按各截图真实尺寸记录，不人为设置设备或主动扩展移动端。
- 专用页50关闭；创建正常停止标记后原66686/a34b49实际join0，两个凭据副本成对退役，原auth/models来源字节相等；再一次冻结99表、155文件、443trace、9规范消息，后续永久只读。全保护链、公开归档、docs检查与提交推送在交付复核节补记实际结果。

## 验证命令

私有运行目录为C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261211-native-disclosure-continuation。辅助check-current.py检查真实API、回复及复制合同，不含UI自动断言。最终运行：run-check.py final-business python check-current.py，实际0；record-source-join.py baseline 66686 a34b49实际0；freeze-phase.py baseline实际0。退休源只允许运行verify-phase.py的只读相等核对，不重开服务、重新摘要或重复冻结。文档检查使用当前package.json声明的bun run docs:check。

## 交付复核

全部36数据库源+1文件档案/2949规范消息的保护链实际通过，原33532/d0c6b2退出0；旧源保持原schema、行、文件、目录、Git与trace，未重开或迁移。新源同样已退役冻结。171项原用户删除全部保留。14张原始JPEG、公开输入、2份原生复制、真实API功能证明及更正review共20项，原字节归档为[续轮复核与误判更正原图](../../artifacts/2026-12-11-native-disclosure-continuation-review.zip)，931585字节；原始旧ZIP未改写。当前文档检查bun run docs:check实际0。

本批交付仅更正两份调查记录、补充上述原图包和三个索引各一条链接。产品无修改，没有声称修复产品或验证其余展开调用。所有本批文件必须清晰提交并依当前上游普通合并、审查完整待推集合和正常推送；不创建发布、标签或PR。实际提交、上游包含关系与结束状态由私有交付checker核对。
