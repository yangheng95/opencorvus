# 项目已有 Office 原件的规范来源快照

- [调查、实施与验证](../../records/2026-11/2026-11-29-spreadsheet-project-read.md)。基线任务已能用只读脚本完成；本批补齐普通 read 到正式 Office 检查器的原件入口。
- [基线结果](baseline-completed.png)、[候选原记录](candidate-records.png)、[候选完整备注与公式](candidate-completed.png)、[真实 read/inspect 工具链](candidate-tool-chain.png) 均为原生桌面交互截图，本人已查看。
- [八张原生资格图](native-review/native-sheet-1.png) 至 [第八张](native-review/native-sheet-8.png) 全部人工复核；真实本地工作簿快照后的原生内容与原件一致，60 断言/21 跨表缓存通过。
- [真实业务事实](business-facts.json)、[基线事实](baseline-facts.json)、[规范来源](snapshot.json)、[聚焦检查](focused-checks.json)、[退役和保护](runtime-retirement.json)、[基线流](stream-facts-run229.json)、[候选流](stream-facts-run230.json)。三格式字节快照检查与 XLSX 原生/真实模型内容验收的范围分别列明。
- [原始字节归档](original-bytes.zip)：36 项，1,102,412B。包含全部六张桌面、八张资格图、实际 4973B XLSX 输入、原生资格源/预览、规范快照/检查输出、原始参与者工具结果、最终回答及聚焦 checker。白名单逐项核对真实字节；仓库外置文本副本规范换行。

17 次精确流均 HTTP200/EOF，原服务句柄均退出 0，两个自有页/监听及成对凭据复制件退役。5450 旧行、84 旧产物及原文件/任务/输入保持，记忆 67 idle/0 pending/0 dropped。

本批没有验证 Office 客户端编辑/重算，没有新的业务交付或下载，也没有 DOCX/PPTX 原生内容模型任务。未改 UI 源码、未运行 UI 自动化。归档排除凭据、完整模型目录、全库、原保护行、私有配置、完整模型请求和不透明推理。
