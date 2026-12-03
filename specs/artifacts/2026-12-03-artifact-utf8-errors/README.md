# 工作产物 UTF-8 解码错误证据

[调查、Recall 与完整验证说明](../../records/2026-12/2026-12-03-artifact-utf8-errors.md)。

旧生产reader把86字节UTF16LE文本误报预算不足，并将a FF b截成有效前缀；修复后严格返回明确解码错误及原生cause。合法UTF8分段、BOM、字节预算和边界合同保持。两份生产缩窗循环已合并为一个标准fatal UTF8窗口解码器。

- [实际工具解码错误截图](after.jpg)：本人在真实Task展开错误详情，随后完整原字节读取成功。
- [真实业务和检查证据](evidence.zip)：前后生产reader结果、34项后端正向测试/类型原退出回执、真实Task HTTP资源及schema、模型产出的程序/四项正向测试与独立实际复跑、JSON/报告桌面截图、两项原生下载与完整bytes核对、自有服务正常退出和原件保护。

本轮84次精确Sol流请求，83次HTTP200/EOF，一次fetch失败后重试完成；81逻辑活动全done。具体底层网络失败原因未知。没有Codex子agent、UI自动化、版本发布或凭据内容。内部native cause保留不等于界面新增cause展示。
