# 工作文件诊断证据

对应 [根因、影响与实施记录](../../records/2026-11/2026-11-28-office-diagnostic-evidence.md)。真实旧稿产生 31 条原生排版问题；本批修复完整诊断在错误生产者被截断丢弃的问题。

- [逐项业务核对](case-facts.json)：真实流式 Sol 会话 7 条消息、正常结束；完整 31 条报告与原生检查器逐对象相等。实际模型请求两次携带同一 9454 字符完整错误；最终回答 31 行 × 7 字段逐项一致。
- [当前真实工具失败](current-failure.json)、[原生报告](baseline-native-issues.json)、[自然回答](final-answer.md)：保留原始编号、形状路径及数值。原稿只读，11480 字节始终相等。
- [失败详情开头](desktop-failure-details.jpg)、[末尾原始证据](desktop-failure-tail-visible.jpg)、[结果表末尾编号](desktop-answer-tail.jpg)、[末尾高度列](desktop-answer-height.jpg)、[中文表头与单位](desktop-answer-header.jpg)：本人逐张人工复核。表格横向滚动查看各列；最后 O31 为 shape100034、16pt、需要21/可用17pt、建议1cm。
- [聚焦正向测试](focused-contracts-formatted.txt)：20 pass / 0 fail / 22 assertions；[后端类型检查](backend-typecheck.txt)、[文档检查](docs-check.txt)、[架构索引](architecture-check.txt) 退出 0。未运行 UI（User Interface，用户界面）自动化。
- [退役事实](runtime-retirement.json)、[实际模型流](stream-facts-run177.json)、[原文件/旧行](facts-run177.json)、[旧公开产物](public-facts-run177.json)、[原任务引用](reference-facts-run177.json)：9 个精确 Sol 流均 200/EOF，原始服务句柄 61399 加入退出 0，配对凭据副本清理完成，专用页关闭、端口退出。保护 23 文件、4135 旧行、74 产物（含6表格）、8 输入、2 任务/23 引用行/59字节原汇总。

[原始字节包](original-bytes.zip) 共 40 成员，保存原稿、修复前失败、实际出站 function_call_output（函数调用结果）、真实消息、请求、人工操作的 AX（Accessibility，可访问性）辅助记录与全部 7 张原截图。其中两张是滚动尚未呈现、查找弹窗过渡的尝试图，不能作为末尾可见通过证据。直接文本副本仅规范行尾/尾部空白，原始字节以 ZIP 为准。未收录凭据、1398 字节私有配置、旧数据库、用户浏览器清单或上游整份源码。

本批真实 Provider 业务案例覆盖 PPTX（PowerPoint Open XML Presentation，演示格式）；DOCX/XLSX 以共享守卫审计及正向合同覆盖，不宣称分别完成真实业务任务。原稿排版本身未修订；未做读屏器语音、桌面 PowerPoint 编辑、移动端或版本发布验收。
