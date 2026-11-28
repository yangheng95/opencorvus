# 类型与状态结算调查证据

对应[Recall、根因/影响与实际验收](../../records/2026-11/2026-11-29-multi-condition-settlement.md)。沿唯一where增加可选and，支持同一行类型与状态两个字面等值条件；原单条件契约保持。

[真实业务检查](business-facts.json)和[独立checker](check-business.py)验证13自然消息、11完成工具、8明细/14原生公式和17.65/7总计；[原输入CSV](settlement-status.csv)、[真实Excel原件](business-review/北仓类型状态结算.xlsx)、[最终交付PDF](business-review/final-preview.pdf)、[实际PNG](business-review/final-page-1.png)均经正式HTTP原字节和不可变发布身份核对。Excel5281字节、PDF144380字节；真实菜单下载逐字节相同。[仅副本状态变化的重算](recalculation-facts.json)由[独立checker](check-recalculation.py)核对已结算23.65/3、待结算0/0、总计17.65/7与完整128格/格式/宽度/原公式。

[23项聚焦正向合同](plan-tests-final.txt)、[核心类型](core-typecheck-final.txt)、[正式原生checker](native-checker.txt)、[文档](docs-check.txt)、[架构](architecture-check.txt)通过。[真实Provider声明](declaration-facts.json)核对12份当前Sol请求的where.and与单条件共享ABI；[原生双条件能力探针](native-probe-facts.json)独立以Decimal对照真实CSV，70命令/14公式通过。

本人实际查看14张图片：

- [初始真实需求](desktop-before-submit.png)、[正式工具基线拒绝及数据](desktop-baseline-summary.png)。
- [新版相同真实需求](desktop-candidate-before-submit.png)、[实际完成页面](desktop-candidate-completed.png)、[展开整页预览](desktop-candidate-fit-page.png)、[真实原件下载菜单](desktop-candidate-download-menu.png)。
- 原生正式checker的[工时](native-review/native-sheet-1.png)、[类型](native-review/native-sheet-2.png)、[数值格式](native-review/native-sheet-3.png)、[原生汇总](native-review/native-sheet-4.png)、[单条件](native-review/native-sheet-5.png)、[字面条件](native-review/native-sheet-6.png)、[双条件](native-review/native-sheet-7.png)，以及上方真实业务PNG；固定原生计划不是模型端到端，真实模型/页面证据另列。

[201八次](stream-facts-run201.json)和[202十五次](stream-facts-run202.json)真实精确GPT-6.1 Sol请求全部流式/200/EOF；[运行时和页面退役](runtime-retirement.json)、[4807旧行保护](facts-run202.json)、[公开产物和记忆](public-facts-run202.json)、[原任务引用](reference-facts-run202.json)及[5文件包身份](managed-runtime-after.json)通过。[原始字节包](original-bytes.zip)保存完整自然请求/响应、原生读回、原件/下载/副本、声明、检查器和全部图片；直读文本副本仅归一换行/尾空格，不含凭据、完整模型目录或私有配置。

未达成项：未启动Microsoft Excel客户端；仅两项同范围字面条件，无任意公式/嵌套表达式。既有默认列宽/中文图表/子会话structured/精确剪贴板问题保留。中文记忆摘要仍有host生成“Saved:”，实际截图已捕获，下一批审计修复；本批不伪称解决。没有新增、修改或运行UI自动化。
