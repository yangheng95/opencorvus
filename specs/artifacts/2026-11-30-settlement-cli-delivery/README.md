# 文本文件交付卡阅读高度证据

对应[Recall、根因和实施结果](../../records/2026-11/2026-11-30-settlement-cli-delivery.md)。

- [真实基线](run313-short-json-fixed-height-baseline.jpg)：仅三行软换行的253字节JSON继承220px最低高度，37行说明初始仅显示约九行。根因是现自然高度样式遗漏File的ResourceTextPreview消费者；四处选择器复用同一声明，不新增尺寸算法或状态。
- [稳定候选](run314-natural-text-cards-stable.jpg)、[查找原值](run314-json-find-value.jpg)、[跳到末行](run314-report-last-line.jpg)、[展开末段](run314-report-expanded-stable.jpg)/[首段](run314-report-expanded-start.jpg)、[JSON展开](run314-json-expanded.jpg)及[关闭还原](run314-inline-restored-final.jpg)均实际桌面交互、本人看图。[视觉记录](visual-review.json)明确过渡帧与关联入口未新增复核的范围，不以自动化或静态检查替代。
- [真实程序与原始输出](run313-baseline-facts.json)、[最终checker](run314-final-facts.json)证明review实际退出0、6/17.65、原组序3/23.65、2/-6.00、1/0.00；status实际退出2、INVALID_AMOUNT/金额/物理第8行。保存与下载JSON逐字节等于原stdout，说明2359字节；八个[原始成果](baseline-owned-output/复核说明.md)保留原字节，空流保留空文件。候选复用同一自然消息和原作品，没有让模型重写成果掩盖布局。
- [检查](focused-validation.json)：正常Node构建58.41秒、CSS变量、渲染公开接口、文档354/26、架构20；只有样式改动，没有UI自动化或镜像实现测试。[退休](runtime-retirement.json)：26准确Sol流全部200/EOF、两个原exec实际退出0，成对凭据/模型目录、端口和本人页退休。
- [数据保护](run314-final-facts.json)：五旧会话完整53/113/46/34/4消息、四Office作品、旧7601行/103作品、23主文件、两Completed Task23行、九输入/三代码/五旧成果、22旧下载保持；新增两下载后24、两规范源后27。125版/9809令牌/idle/待处理0/丢弃0，候选30记忆行精确不变，覆盖130由真实输入自然产生。

raw-evidence.zip每个成员直接与原scratch字节比较。展示日志只规范换行与尾空白，八个原始成果不转换。完整请求、推理、消息、记忆、数据库、凭据/模型目录、历史ZIP和私有配置不归档。未修改业务脚本/输入/依赖/持久格式或发布版本。
