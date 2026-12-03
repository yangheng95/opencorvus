# Diff 公共段查找与真实补丁应用证据

完整记录见[调查与实施规格](../../records/2026-12/2026-12-03-diff-patch-handoff.md)。本人独立操作隔离真实开发/ui，没有Codex子agent或UI自动化测试。模型精确openai/gpt-6.1-sol全流式，成对现有凭据和完整模型目录预检通过，凭据未进入归档。

原始真实任务：6行十进制回执增加--by-channel，保留空渠道/退款/真实0/18位小数。默认与分组完整报告、三项标准库子进程正向测试均实际0；真实原生2356B下载patch已git apply -p0到原文件，应用后再次3项正向测试0。原84行/修改114行完整source真实Tool和HTTP200一致，原输入bytes和Git身份保留。

真实基线：原生查找decimal_value并下一项，54行公共段仍折叠；手动展开后28行当前选择才可见。不是无匹配、输入未提交、原文丢失或文件路径问题。baseline-search-next-settled.jpg为明确失败，baseline-manual-reveal.jpg为同一选择手动揭示证据。输入提交/展开/查找旧帧单独保留，不冒充稳定结果。

原35415→266091/0、observer69666→1eda03/0/health200，29精确Sol200/EOF、27逻辑done0retry、两sessions29完整消息、一个Work输入/零Task。一次冻结92表43文件233653B；消息工具首次缺ID文件，补齐实际IDs后完成一次MessageStore快照，原DB未重冻。旧原件保护入口及本批source事实均保留。

[修复前](before.jpg)是查找并Next后54行公共段仍隐藏；[修复后](after.jpg)为同一原件从全新折叠状态查找，左21行/右22行对应原文直接可见。[完整归档](evidence.zip)包括全部原生截图、一次冻结的原始数据库/文件/消息、真实请求/错误、原输入、程序/测试/报告、两次完整patch下载及真实Git应用和程序测试收据。

本人查看候选右正则/左文字独立初始状态，两栏同步揭示；Next/Previous、右新增函数独立查询、换行切换、收起再展开、英文深色原生Next及恢复中文/系统100%、原生button回车、完整行内查询与原文同屏均有实际截图。只读候选45426→ba805d/0，模型请求0，全部自有683/697/700/704/711已关。候选HTTP200完整payload等于原冻结事实，原生第二2356B patch与基线全部bytes一致，实际Git应用后3项正向测试0。

现pure export50测试55断言、overlay类型/renderer公开表面及57.48秒Node构建通过。首Node因Bun patch留下直放工作区目录导致style-mod解析失败，保存该本批准备目录后由正常frozen-lockfile安装恢复原junction和完整同一patch，原构建命令重跑0；未增加别名或外部化依赖。库patch生成的空.bun-tag条目已精确移除，package/lock原bytes保持。过程旧帧、句柄声明错误和消息freeze缺ID的工具故障均诚实保留，不当产品根因。

纯UI修复不新增/运行UI自动化。未实测多选择、多行正则跨公共段、统一单栏/CJS实际DOM、大文件、屏幕阅读器或移动端；没有发布版本。
