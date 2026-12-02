# JSON 交付快照错误隔离证据

[实施规格](../../records/2026-12/2026-12-03-json-snapshot-recovery.md)包含Recall、真实Task、错误边界根因/影响分析和完整验收。本人操作，没有Codex子agent或UI自动化。

- 基线选择47B故意无效JSON后，外层错误边界将三资源列表一起替换，无法切回有效JSON/报告；主Task页面仍存活。JSON原件和传输/manifest均正确，不修坏样本。
- [局部错误](local-error.jpg)：候选63974/ui的同一正式快照，三资源列表仍可选，原JSON.parse诊断保留在当前内容。组件初始化前建立原生文件级边界；现有keyed资源切换自然建立新边界，无额外缓存/reset watcher/原文fallback。
- [恢复有效JSON](recovered-json.jpg)：本人按Return选valid，正常搜索28.25，显示2节点与原字符串。又读取实际报告、切回错误、关闭再重开仍能恢复。英文深色同样实页和截图复核，最后恢复中文/系统/100%。输入中间帧和重开前父页都保留但不作最终通过。
- 原生下载284/47/3921B三份逐字等于正式快照和工作区；生产manifest/ref checker通过。独立复跑真实Task Python CLI退出0，原值/类型、JSONDecodeError3/13/41和3921B报告保持。JS原诊断44/4/1来自实际浏览器parser，与Python分开保留。
- 真实业务103次精确openai/gpt-6.1-sol全流式200/EOF，101逻辑活动done；observer先health200/原退出0，业务原退出0，配对凭据/目录副本退役。候选0模型/原exec3720→38d9bd/0。完整92表、74文件892931B、5session95完整消息和先前全部证据链保护25366c/0。
- [证据包](evidence.zip)含原基线/候选截图、正式三资源/三下载、真实脚本/报告/日志、生产数据checker和原join收据。排除凭据、模型目录内容、数据库、完整私有消息和Provider原trace；不宣称脱离私有源可复演整条保护链。
- 类型/Node构建/CSS和renderer检查通过，仅补充实页。纯UI错误归属修复，无新增UI测试/非UI协议变化；未发布版本或验收所有格式/移动端。
