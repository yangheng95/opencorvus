# PDF查找大小写选项证据

对应[Recall、根因和实施结果](../../records/2026-11/2026-11-30-pdf-match-case.md)。

- [校对原PDF](case-sensitive-handoff-review.pdf)3710字节及两张输入页图由本人查看，每页三种原始标识各一次，明确为人工阅读输入，不是业务事实。[真实基线](run311-case-insensitive-six-matches.jpg)只有默认六匹配，应用固定caseSensitive:false。
- [默认六处](run312-default-six-matches.jpg)、[大写两处](run312-upper-case-two-matches.jpg)/[跨第二页](run312-upper-case-page2.jpg)、[小写](run312-lower-case-two-matches.jpg)/[混合大小写](run312-mixed-case-two-matches.jpg)均实际页面/本人看图。唯一共享Checkbox将本地值送原PDF.js控制器，不复制算法或修改原文。
- [键盘恢复六处](run312-keyboard-restored-six.jpg)、[关闭再开保留选项](run312-reopen-retains-option.jpg)、[英文侧栏](run312-english-case-sidebar.jpg)/[Enter回绕](run312-english-enter-wrapped.jpg)、[独立默认状态](run312-independent-attachment-sidebar.jpg)/[独立精确高亮](run312-independent-exact-highlights.jpg)、[切换CSV再回PDF重置](run312-source-switch-resets-option-stable.jpg)均本人复核。
- [第三入口作品卡键盘](run312-artifact-expanded-case-keyboard.jpg)和[可见标签鼠标点击](run312-artifact-expanded-case-label-stable.jpg)通过；该旧PDF仅N01一处，不把它当六转二语义验收。[视觉记录](visual-review.json)列17张桌面结果、过渡帧及初期鼠标输入限制，不以失败/过渡帧充成功。
- [检查](focused-validation.json)：正常Node构建73秒、类型、两语言3475键、样式/公开接口/文档；私有初次编译器路径错误原日志保留并重跑正确包脚本。纯UI改动未增加镜像测试，无UI自动化。
- [真实只读任务和最终保护](run312-final-facts.json)、[退休](runtime-retirement.json)：四完整消息/两工具，旧53/113/46/34消息、全部旧输入/数据/作品和22下载/25规范资源保持；124版/9608令牌/idle/待处理0/丢弃0，候选30记忆行精确不变。8准确Sol流全部200/EOF、原exec退出0、成对目录/端口/本人页退休，原中文恢复。校对PDF留原项目路径作为第三保护参考，保持来源可读。

raw-evidence.zip逐成员直接与原scratch字节比较，展示文本仅规范换行/尾空白。完整请求、推理、消息、记忆、数据库、凭据/模型目录、历史ZIP及官方完整源码不归档。未修改依赖/原PDF/业务代码/数据库或发布版本。
