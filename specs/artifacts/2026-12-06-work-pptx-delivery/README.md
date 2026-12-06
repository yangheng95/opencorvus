# 真实演示文稿与原始备注导出证据

本批修复Presentation Markdown导出把plain-text备注当普通段落导致换行与TAB缩进折叠的问题。真实菜单下载的基线MD在真实File预览复现；唯一exporter现用动态text围栏保留原文，复用对话导出的同一围栏算法。PPTX原件、原生备注、配图及正文Markdown保持各自原有数据来源。

详见[调查、Recall与交付记录](../../records/2026-12/2026-12-06-work-pptx-delivery.md)。[evidence.zip](evidence.zip)含自然请求/普通输入、实际PPTX及四页PNG/原生备注与图表资格、正式producer/receipt/artifact记录、真实菜单下载、同一原件重导出、本人查看的27张资格桌面图与33张原始截图、聚焦88测试137断言、类型/Node构建/文档检查、运行退出与只读完整保护摘要。

基线23466B与候选22997B均为真实四页16:9可编辑原生结构；四notes与输入逐字相等，七渠道按原序保留正负零/两位小数，24.25/负2零2正确。候选实际Markdown1076B与正式exporter全文相等，四literal notes通过真实CommonMark Lexer逐字还原。同一基线原件的重导出另保留原PPTX/四PNG全bytes，在真实File目录与预览逐页查看四原notes，空行/换行/TAB保持。长行仍使用现有代码块横向滚动，不改为自动换行。

候选首次28个第3页文本框高度不足的原生错误、23443B首版原件完整保留；模型自行修订并重新validate/读取四PNG/交付，未放宽检查或遮蔽错误。基线checker首次误要求缓存数据和embedded XLSX、五条旧序列化期待、隔离构建缺完整依赖与共享输入、失效浏览器截图等问题均如实记录。01/02早期裁图与过渡图、恢复部分卡片图不充当完整页资格；具体名单见每阶段visual-review.json。当前真实图形未声称PowerPoint客户端编辑或像素保真，未覆盖移动端或其他格式。

基线16流/14逻辑done、候选22流/20逻辑done，全为精确openai/gpt-6.1-sol流式HTTP200 EOF、零Provider重试；observer与runtime均原actual0后auth+完整models成对退休、源全文保持。每阶段完整MessageStore、92表全行、全部文件目录/两Git四trace各一次冻结；递归只读保护前批870加本批16+22=908完整消息。完整消息、数据库、源trace/请求体仅本机保留，归档只含脱敏资格摘要；auth/models及其他用户页面不进入归档。

本人创建的15/16和17/19/21均关闭，临时viewport已reset；清单中的其他任务14/18/20未操作。现有171用户删除、五脏索引及并行UI工作全部保留。本批候选构建输入固定2666d49加本批三修复文件，未用其他任务未提交源码或其dist；不对后续并行UI设计作额外视觉背书。不创建branch/worktree、tag、Release或PR。
