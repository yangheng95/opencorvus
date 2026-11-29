# 明细与汇总工作表证据

对应[调查及验收记录](../../records/2026-11/2026-11-29-cross-sheet-aggregates.md)。正式能力增加同一公式对象的可选source_sheet，当前计划/原生资格及精确Sol真实业务均通过。未更改应用版本、数据库、依赖或OfficeCLI。

- `baseline-*.png`：本人在现版本实际提交北仓两表任务，明确得到跨表能力限制；正式四工具均completed、会话stop。
- `candidate-task-ready.png`：同一业务要求在候选独立对话实际提交。`candidate-delivered.png`是卡已发布而最终回复仍流式输出的中间帧；`candidate-detail-page.png`/`candidate-summary-page.png`/`candidate-final.png`是本人整页、换页和下载菜单交互后的实际页面，最后已空闲。
- `business-facts.json`：正式HTTP原XLSX5751字节、最终PDF155612字节/两页、两PNG；实际native公式/计算值与CSV Decimal核对、openpyxl原件检查和真实Downloads字节核对。`actual-*.json`为本次正式工具输入与产物输出，不是完整模型请求。
- `cross-read-facts.json`/`cross-recalculated-facts.json`/`forward-read-facts.json`：固定1.0.158五受管文件的特殊表名、14原生公式、改源重算与后方来源探针。`business-recalculation-facts.json`是实际交付副本改源后的18.65/7、24.65/3及0/0。
- `native-checks.txt`：正式author→inspect→validate→receipt-authorized deliver、8表/46断言通过；`final-plan-checks.txt`为61项/65正向断言。`runtime-retirement.json`及两个`stream-facts`记录22真实精确流HTTP200/EOF、两服务原句柄exit0、成对凭据/模型目录与监听/页面退役、原数据保护和记忆idle。

`original-bytes.zip`保存上述证据的原始字节、实际CSV、原生探针/正式资格与真实交付XLSX/PDF、12张原生文档PNG和本批聚焦checker。19张图片（7桌面＋12文档）均本人实际查看。外部文本副本只统一仓库换行；ZIP逐成员核对原字节，不能以外部文本重新计算身份冒充行为验收。

模型实际读取两页验证PDF，未单独read每张PNG；最终两PNG另由本人查看。未在Microsoft Excel客户端验收打开、编辑或打印。没有UI产品修改或UI自动化。凭据、模型目录、完整数据库/请求、私有旧行/文件快照均未归档。当前提交推送仍在进行，最终实际远端结果保存在本地delivery-result.json，记录不预写成功。
