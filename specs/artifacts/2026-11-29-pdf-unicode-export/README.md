# PDF 原文语义映射证据

对应[调查与交付记录](../../records/2026-11/2026-11-29-pdf-unicode-export.md)。

- `original-preview.pdf`：既有真实模型业务任务交付的三页 PDF，105040 字节，原件保持。第 3 页四个 `/ActualText <FEFF9875>` 保存普通“页”；字形的 ToUnicode 别名为“⻚”。它是纯 PDF 解析合同的真实输入，不是浏览器或 UI 测试夹具。
- 正向检查命令：`bun run --cwd packages/overlay check:pdf-text`，由 Node.js 分别启动四种已安装 worker，覆盖真实解析、流式文本、编码、作用域与字形位置。

15 张 `desktop-*.png` 是本人的真实页面交互截图；`desktop-artifact-second.png` 是落后一帧的中间图，`desktop-artifact-second-stable.png` 才是稳定的第二处高亮。`desktop-selection-attempt.png` 对应首次空拖选，最终单字复制证据为 `desktop-copied-page-character.png` 与 `desktop-selected-page-character.txt`。这些不是截图基线或 UI 自动化测试。

`pdf-original-semantics-facts.json` 展示原件 46 个 ActualText 跨度及第 3 页四个普通“页”，`original-font-alias-facts.json` 是只读字体映射事实，不含字体二进制。`business-reading-facts.json`、`business-final-reply.md` 和两张 `desktop-business-*.png` 对应本批真实模型任务；其唯一工具实际重新读取原 PDF。`runtime-retirement.json` 与 `stream-facts-run216.json` 保留正常退役和五个流的 EOF 证据。

`original-bytes.zip` 保存白名单原始检查日志、调查脚本、三组文档渲染对照及原生页面截图。ZIP 逐成员与当时原始文件比较，证明归档完整；不以源码摘要冒充功能验收。相关补丁仅覆盖 PDF.js 的四种 worker，参考 Mozilla/pdf.js#22315 的 abgrad 提案，按固定版本适配，未声称上游已合并。

提取字体、凭据、模型目录、完整请求正文、数据库和私有保护快照只留本地，不进入此目录。原始 PDF 和 Word 属于既有授权验收任务；OfficeCLI 与应用版本未变。
