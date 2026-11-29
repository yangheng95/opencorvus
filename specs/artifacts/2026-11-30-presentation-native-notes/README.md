# PPTX原生讲者备注证据

对应[Recall、根因和实施](../../records/2026-11/2026-11-30-presentation-native-notes.md)。

- [基线真实能力缺口](run306-native-notes-capability-gap.jpg)：严格作者没有notes、安全包缺五类原生部件、交付没有源备注投影；[实际旧生产检查报错](native-notes-current-package-check.json)及[原生换行证据](native-notes-normalization-facts.json)支撑根因，不只依据模型回答。
- 当前唯一作者用原生set notes/lang，LF规范后保留空行、制表符、字面反斜线和XML字符。inspect/validate/最终交付均从实际PPTX query notes；沿既有安全文本备注区及Markdown导出，无平行备注输入或UI实现。
- [第一页正文](run307-slide1-expanded.jpg)、[备注1](run307-slide1-notes.jpg)/[2](run307-slide2-notes.jpg)/[3](run307-slide3-notes.jpg)/[4](run307-slide4-notes.jpg)、[隐藏备注后的正文](run307-slide4-notes-hidden.jpg)及[返回会话页序保留](run307-slide4-inline.jpg)均本人实际交互和看图。[视觉记录](visual-review.json)明确七主要结果、一下载补充、两基线/一输入；两个非目标私有帧排除。
- [独立原生读回](native-candidate-facts.json)、[四页实际query](native-candidate-query.json)及逐页get语言zh-CN：178/182/176/187字符原文与实际公开payload、页面和下载Markdown一致。[真实PPTX](run307-final-source.pptx)24509字节，[实际下载的Markdown](run307-downloaded-notes.md)2864字节；四张最终PNG保留。实际最终验证模型请求[各四图输入](run307-model-render-input-facts.json)，不是仅凭模型自述。
- [聚焦验证](focused-validation.json)：19测试38断言、最终实际三页原生生命周期1测试13断言、类型/profile和文档；首轮新增样本漏color的失败原日志保留，补样本后重跑。无UI源码变化，继续已交付main-DIsO9T78.js；未新增/修改/运行UI自动化。
- [真实候选事实](run307-candidate-facts.json)与[退休](runtime-retirement.json)：46消息保留原26完整前缀、21工具完成，两个作者版本最终一交付；53/113旧消息、7601旧行/103旧作品、全部旧输入/源/下载通过。34记忆行保留两个自然待处理输入，120版/9957令牌/capacity_reached/pending2/dropped0，无清空/忽略/手工绕过。
- 基线5流、候选27流全部准确gpt-6.1-sol/streaming/200/EOF，原exec均实际退出0，成对目录、端口、本人页退休。限定桌面、锁定OfficeCLI/本地浏览器；不宣称Microsoft PowerPoint应用像素一致或40页最大规模资格。

raw-evidence.zip逐成员与原scratch字节直接核对，展示文本仅规范换行/尾空白。完整请求/推理/消息/记忆/数据库/凭据/模型目录/历史ZIP及官方完整源码不归档。
