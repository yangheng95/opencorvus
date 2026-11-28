# 对话与引用附件归档证据

对应[方案、根因与影响分析](../../records/2026-11/2026-11-29-conversation-attachment-bundle.md)。本批新增真实对话附件ZIP，修复嵌套标签漏改链接及Markdown图片按钮语言目录截断；不含凭据或私有配置。

[实际页面下载包](conversation-actual.zip)475492字节，包含完整23消息、可读Markdown、引用清单和原Excel/最终PDF/上传CSV/最终PNG。八条可读引用都对应真实本地member；24份原始记录完整。[独立包检查](bundle-facts.json)核对正式API与原字节，[服务关闭后的离线检查](bundle-offline-facts.json)读取同一原包。[独立Markdown与真实任务检查](bundle-graph.json)核对6明细、5汇总行、10原生公式及普通Markdown/JSON；[Node checker](check-bundle.mjs)、[Python checker](check-bundle.py)不调用产品导出实现。

[最终83项纯格式/ZIP合同、139断言](format-tests-complete.txt)、[类型检查](overlay-typecheck-complete.txt)、[普通Node构建](overlay-build-complete.txt)、[语言目录](i18n-check-final.txt)、[文档检查](docs-check-final.txt)、[架构检查](architecture-check-final.txt)均通过。fixture只证明局部归档合同，原Office/图片有效性由真实原件与本人页面复核支持，没有UI自动化测试。

[run199九次真实模型流](stream-facts-run199.json)与[run200两次流](stream-facts-run200.json)全部精确GPT-6.1 Sol、streaming/200/EOF；[实际任务提交](handoff-submission.json)、[数据保护](facts-run200.json)、[公开产物与记忆](public-facts-run200.json)、[原任务引用](reference-facts-run200.json)、[运行时退役](runtime-retirement.json)和[OfficeCLI包身份](managed-runtime-after.json)保留精确证据。

本人查看十张真实页面截图：

- [上传选择器工具限制](desktop-upload-tool-limit.png)、[正式API上传后页面的原CSV](desktop-uploaded-preview.png)。
- [真实任务的完整结果](desktop-handoff-final.png)、[原图片预览](desktop-image-preview-before.png)、[初始ZIP菜单](desktop-bundle-menu-zh.png)。
- [最终构建冷启动](desktop-final-cold.png)、[中文菜单](desktop-final-menu-zh.png)、[英文菜单](desktop-final-menu-en.png)、[英文图片预览](desktop-final-image-en.png)、[恢复中文](desktop-final-restored-zh.png)。

[原始字节证据包](original-bytes.zip)保留下载的ZIP/Markdown/JSON、完整正式快照、首个发现缺陷的ZIP、实际模型提交和响应、checker、原文件及截图；直读文本副本仅归一换行/尾空格，包内保持原始字节。未归档私有项目配置、凭据、模型目录或受保护数据库备份。

未达成项：浏览器文件选择器受扩展file URL权限限制，上传使用产品正式API并由真实SSE自然显示；旧721页面因debugger绑定失败仍列于浏览器，两项当前验收页已关闭，全部专用服务与成对凭据/目录副本已退役。外部网页仍需联网；既有列宽/中文图表/子会话structured/系统剪贴板/Excel客户端限制见方案，不据本批宣称解决。
