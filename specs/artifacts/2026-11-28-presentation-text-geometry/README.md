# 演示文本物理尺寸证据

对应[规格](../../records/2026-11/2026-11-28-presentation-text-geometry.md)。修复文字单位/行距预算的实际工具说明，以及 Markdown 作者参考没有进入正式生成载荷的问题；沿用同一原生检查器和模型自主排版。

- [原件几何](baseline-geometry.json)与[完整原生问题](baseline-native-issues.json)复现此前首稿 31 处、第二稿 1 处高度问题，坐标与点数字号实际正确。原件位于 ZIP，不根据模型自述推断根因。
- [三轮实际上下文与作者输入](round-facts.json)：实际技能参考 40/72/76 行、作者调用 3/2/1 次，前两轮校验问题为 [24,1]、[2]；最终一次作者/一次校验通过。最终[实际技能正文](skill-reference-run176.txt)与当前准源完全一致，真实出站字段声明在 ZIP 中。
- [初轮交付](partial-publication.jpg)、[载荷更新后的独立列交付](projected-publication.jpg)、最终[内联图](final-inline.jpg)/[展开图](final-expanded.jpg)共四张原生截图，均本人查看。六条原记录、分类 3/23.65、2/-6.00、1/0.00、全量 6/17.65 和来源/结论边界完整；没有 UI 自动化、DOM 或截图差异断言。
- [最终实际业务事实](final-delivery-facts.json)、[可编辑原件](北仓结算复核单.pptx)与[原生菜单下载事实](final-browser-download.json)：11468 字节下载原件与公开附件完全相同。最终真实任务 13 消息、finish=stop，模型也实际读取 PNG。只有每轮一个案例，不声称统计成功率或所有排版都能一次通过。
- [原生完整生命周期](native-lifecycle.txt)：原句柄 86235 加入退出 0、1 案/7 断言，实际读取 32pt/26×1.9cm 与 18pt/29×2.25cm 的可编辑文本。类型 95692/36206 加入退出 0；[类型](backend-typecheck-final.txt)、[文档](docs-check-final.txt)、[架构](architecture-check-final.txt)通过。
- [原数据](facts-run176.json)、[71 公开交付/八原输入](public-facts-run176.json)、[任务引用](reference-facts-run176.json)、[本批三轮保持](round-retention.json)：23 文件/3895 旧行、6 表格、2 完成任务/23 行/59 字节原汇总保持，三轮新消息/交付/原件也保持。记忆 revision33/idle、pending0/dropped0。
- [退役与流式事实](runtime-retirement.json)及 stream-facts-run173–176：四服务共 52 个精确 Sol 请求均 200/EOF（包含前置/标题/自然修订）；原句柄 53406/99853/38910/47554 全部加入退出 0，配对副本清除、51776 与自有 528 页退休，原生五文件仍为锁定 1.0.158。

[原字节 ZIP](original-bytes.zip)含 78 项，包括 42 个展示文件原字节、失败/中间/最终源文件与渲染、三轮真实请求/消息/交付、实际出站字段声明、浏览器原件及八输入。展示文本只规范行尾；ZIP 保留原始记录，不含凭据、私有配置、上游完整源码或无关历史。Python 检查为数据、模型上下文和原生文档合同，不自动断言产品 UI。

已有长错误诊断截断、图表标签限制保留为下一批线索；实际屏幕阅读器语音、PowerPoint 桌面编辑、移动端和发布均未声称验收。
