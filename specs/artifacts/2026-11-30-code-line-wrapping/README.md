# 代码长行实页证据

共享代码视图现在可切换自动换行与横向阅读，默认开启；当前文件、只读历史版本与双栏差异共用一个控制实现。原文、撤销、保存和搜索保留在原编辑器。双栏长行的实际宽度问题经截图发现并修复。

- [规格与 Recall](../../records/2026-11/2026-11-30-code-line-wrapping.md)：实施前根因、影响、首候选失败及最终方案。
- [本人视觉复核](visual-review.json)：正式19张真实桌面截图，覆盖中英、原逻辑行/横向阅读、实际保存/撤销、只读历史搜索和最终等宽双栏；未运行UI自动化。
- [聚焦验证](focused-validation.json)：类型、双语3482键、样式与完整Node构建通过。最终为 `main-BTEL1dOm.js`，59.76秒。
- [真实模型任务](model-task-facts.json)、[独立CLI](independent-cli-facts.json)：准确Sol完成日志分析工具，16自然消息/14完成Tool；原3测试和额外3组真实CLI得到完整正确JSON/CSV，总请求4、成功3、错误1、耗时800毫秒。
- [真实保存正文](desktop-file-save-facts.json)：实际编辑/切换/保存为2304字节，原编辑器撤销并保存后精确恢复原2258字节；原JSONL1677字节保持。
- [运行器退休](runtime-retirement.json)：三个原进程实际0，22准确流200/EOF，配对临时目录、端口和自有页退休，中文恢复。
- [消息保护](post-push-message-reader.json)：29完整生产投影精确；旧52与新4自然记忆、原项目文件/Git、72资源、48下载和三PDF均保持。

[原始ZIP](raw-evidence.zip)逐成员直接对照原scratch字节，[清单](raw-evidence-manifest.json)记录成员。私有完整消息、AX、记忆正文、数据库、凭据与模型目录不提交。新项目原始输入、模型源代码和独立报告在ZIP中保留；不以源码摘要作为功能验收。

已另存原JSONL相对链接离开会话的真实现场，根因待下一批调查，本批不宣称已修复。换行选择仅属于当前挂载视图，不是持久设置。版本0.1.57/schema15不变，无Release/tag/PR。
