# 含 UTF-8 签名的 JSON 原件阅读证据

[实施规格](../../records/2026-12/2026-12-03-json-signature-reading.md)记录先调查分析再实施的完整Recall。本人操作，无Codex子agent或UI自动化。

- [基线](before.jpg)：真实完成Task最终config.json480B、application/json，HTTP200原bytes正确，JSON.parse在开头U+FEFF报SyntaxError；Python直接json.loads原bytes成功。RFC8259允许接收parser忽略签名，本批扩展此能力，不声称标准强制接受。
- [候选](after.jpg)：同一最终快照/480B原件，JSON树19节点；本人按Return展开第一设备，quantity0/enabled false/inspection null和金额字符串21.10正确。内部literalSignature可检索，空串保留。只有JSON格式投影识别一个起始U+FEFF；原reader、原文和下载不改，字面U+FEFF键/值仍是真实数据。
- 源快照实际两资源，读取报告再键盘返回config；英文深色false查询4节点/ancestor正常，恢复中文/系统/100%。[证据包](evidence.zip)保留9截图；各加载/展开/details过渡帧明确保留，仅相应settled图证明完整结果。报告只检查首部与切换，未宣称全篇视觉通过，窄视图长行右沿留待后批调查。
- 两次原生下载config.json480B和verification(1).md4142B，全bytes等于正式快照；EFBBBF/23CRLF/内部第二签名字符保持。零宽字符身份由实际bytes和纯数据输出证明，不以肉眼看不见它作断言。
- 22聚焦纯数据正向测试/22断言通过；旧实现16pass/6有效签名case失败，改后一行全部通过，真实语法错误仍返回SyntaxError。类型/正式Node独占构建/renderer/CSS均通过，只作补充。私有副本实际包装CLI及子CLI退出0，原报告保留，不伪造新运行cwd/timestamps等于旧报告。
- 原业务130次精确Sol全流式200/EOF、128逻辑done，observer先health200/原退出0，业务原退出0、配对副本退役；92表/77文件1563197B/5session118完整消息冻结一次。候选0模型/原93597→3bd026/0；完整保护98219→fa8bec/0含所有历史原件链。包排除凭据、模型目录内容、DB、完整私有消息及原Provider trace，不宣称包可脱离这些私有源复演全链。
