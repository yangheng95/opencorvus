# 行内转义符保持代码呈现

[规格与根因](../../records/2026-11/2026-11-29-markdown-escape-codes.md)。同一真实模型回答的 `\n`、`\t` 曾被画成文件链接，点击后打开不存在的 n 文件；单一分类规则补齐反斜杠单段根词的结构歧义处理。

- 前态：[原回答](baseline-original.png)、[实际错误文件](baseline-click-error.png)。
- 后态：[普通代码](candidate-original.png)、[点击保持阅读](candidate-code-click.png)、[真实相对文件链接](candidate-file-links.png)、[正确源码](candidate-source.png)。全部本人真实交互及人工复核。
- [文件读取事实](file-read-facts.json)、[前态历史](history-facts-run231.json)、[后态历史](history-facts-run232.json)、[聚焦检查](focused-checks.json)、[保护及退役](runtime-retirement.json)、[前态流](stream-facts-run231.json)、[后态流](stream-facts-run232.json)。
- [原字节归档](original-bytes.zip)：22项/1,383,870B，全部九张桌面、两条原参与者回答、后端历史checker、完整真实构建输出及事实。包含一个面板动画中间帧与一次纠正的错误直达入口，详见规格，不将这些过程图宣称成功。

完整构建/类型/语言/样式/文档检查通过。原服务句柄51611/55532实际退出0，四次Sol预检流均EOF，自有页面/监听及成对凭据退役。5514旧行、84旧产物、原文件/输入/任务保持，记忆67空闲。未运行UI自动化，没有新业务模型任务；只验收已真实完成回答的呈现与一个真实相对文件链接，不宣称全部渲染消费者的视觉覆盖。
