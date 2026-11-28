# 演示阅读播报证据

对应[规格](../../records/2026-11/2026-11-28-presentation-announcement.md)。锁定 Reveal 6.0.1 的单一原生播报节点随真实当前内容更新；不是屏幕阅读器语音测试。所有桌面交互与 14 张原生截图均由本人操作和查看，未使用 UI 自动化测试。

- 修复前：[首次发表原生 AX](baseline-fresh-publication-ax.txt)与[展开截图](baseline-fresh-expanded.jpg)显示正确六条记录和 1/1，播报仍“加载中….”；[历史冷读截图](baseline-cold-history.jpg)是标题已正常的对照。
- 修复后：[首次发表现场](candidate-fresh-publishing.jpg)、[当时原生 AX](candidate-fresh-publication-ax.txt)、[完整展开截图](candidate-expanded.jpg)和[完整 AX](candidate-expanded-ax.txt)显示当前标题播报“北仓接班复核卡.”。没有先翻页或刷新；[实际业务事实](candidate-delivery-facts.json)与[可编辑原件](北仓接班复核卡.pptx)保留六条原记录、分类 3/23.65、2/-6.00、1/0.00 和全量 6/17.65。
- [真实下载核对](candidate-browser-download.json)：菜单实际下载的 11213 字节文件与公开原件完全一致。CUA download 事件等待超时，实际浏览器文件已保存；保留该观测限制，不伪称事件等待通过。
- 语义历史演示：[首屏并排备注](semantic-notes-first-settled.jpg)、[键盘第二页](semantic-keyboard-second.jpg)、[键盘第三页](semantic-keyboard-third.jpg)、[英文控件](semantic-english.jpg)，以及对应 AX。semantic-notes-first.jpg 为备注打开后的排版过渡，不能当稳定布局通过；第三页备注开启时下方正文需要继续滚动，不声称所有正文一次可见。
- 原生三图片：[第一页](image-three-first.jpg)、[第二页](image-three-second.jpg)、[第三页](image-three-third.jpg)及对应 AX 证明按钮导航、图片、页码和标题播报一致。图片容器点击后右键没有获得焦点，原始尝试保留在 image-three-second-ax.txt；实际第二页通过下一页按钮到达，不将该尝试当图片键盘通过。原生横向图的密集外侧负值标签仍属既有渲染限制。
- [流 171](stream-facts-run171.json) / [流 172](stream-facts-run172.json)：共 35 个精确 GPT-6.1 Sol 流请求均 200/EOF，包括前置、标题和自然修订；真实业务为两次。候选经过三次作者调用及两次文字高度失败后自然完成，17 条消息、finish=stop，不声称一次成稿。
- [数据保护](facts-run172.json)、[公开交付与八输入](public-facts-run172.json)、[任务引用保护](reference-facts-run172.json)：23 文件、3727 旧行、69 旧交付/6 表格、2 完成任务/23 行/59 字节汇总保持；修复前 14 消息/11365 字节原件保持。记忆 revision30/idle，pending0/dropped0。
- [类型](overlay-typecheck-final.txt)、[正常构建](overlay-build.txt)、[语言](i18n-check.txt)、[样式](css-check.txt)、[文档](docs-check.txt)、[架构](architecture-check.txt)通过；类型原句柄 91447、构建 53513 均加入退出 0，不替代桌面视觉。
- [退役事实](runtime-retirement.json)：171 原句柄 8071、172 原句柄 94728 均加入退出 0，排空、配对副本清除、51776 退役；自有 520/523 页面已关闭，未操作用户或未绑定旧页面。原生包五受管文件保持锁定 1.0.158。

[原字节 ZIP](original-bytes.zip)含 82 项：71 个展示文件的原字节、两次实际消息、真实浏览器下载和八个原输入。展示文本副本规范行尾，ZIP 保留原文与原截图；不归档凭据、私有项目配置或无关历史。归档中的 Python 只检查后端数据、实际附件和文档源，不自动断言 UI 文案、DOM 或像素。实际屏幕阅读器语音、媒体播放、PowerPoint 桌面编辑、移动端和发布均未声称验收。
