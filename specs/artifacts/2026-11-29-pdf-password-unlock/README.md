# PDF 密码解锁证据

对应[调查记录](../../records/2026-11/2026-11-29-pdf-password-unlock.md)。19张PNG为本人真实桌面交互截图，不是UI测试、截图基线或自动差异断言。

- 两张`baseline-*.png`确认旧版合法加密PDF落到一般错误及真实PasswordException。
- `candidate-initial/incorrect-*.png`、`candidate-empty-password.png`记录中英文口令反馈；截图仅为空输入或已清空的提交结果。
- `candidate-unlocked-*.png`及`candidate-wide-details.png`记录三页原排版、普通“页”四命中和真实复制。`candidate-copied-page.txt`是该次Ctrl+C的原字符。
- `candidate-switched-B.png`与`candidate-reopened-english-B.png`是独立文档请求和关闭重开。`candidate-switched-ordinary.png`是离屏点击未完成切换的中间图，仍为B；成功普通PDF是`candidate-ordinary-after-password.png`，最终中文恢复是`candidate-final-chinese.png`。
- 两个`locked-review-*.pdf`是独立AES-256输入，原三页内容流保持。随机口令仅私有scratch，不含在归档或提交中；生成器可在新的授权临时目录生成新口令/新输入。
- `encrypted-delivery-facts.json`、保护及退役事实记录两次实际下载/正式HTTP回读/解密原文和正常清理。`original-bytes.zip`按白名单保存原始日志、脚本和文档输入，并逐成员核对归档完整。

只在文件工作台实际进行了加密解锁，不假称另外两个消费者或新的模型业务任务已逐项实页验收。Provider凭据/完整模型目录仅成对供启动预检，六流全部EOF；随机测试口令、凭据、模型目录、完整请求正文、数据库与私有保护快照不归档。
