# 日志时间原件与本地显示证据

本人在项目开发服务真实交互，逐张截图人工复核；未新增或运行 UI 自动化测试。

- [中文原始时刻与本地时间](run406-original-clock-and-local-zone-zh.jpg)：原始 `2026-12-01T03:38:56.995Z` 与本地 `2026/12/01 GMT+8 11:38:56.995` 同时可核对。
- [英文时区搜索](run406-current-locale-offset-search-en.jpg)：英文日期、完整三位毫秒及 GMT+8，原始诊断消息保留。
- [安全原始证据包](raw-evidence.zip)及[逐成员清单](raw-evidence-manifest.json)：8原截图（7最终通过、1基线）、两份真实服务原观测、声明合成对照、自然任务原输入/输出、复制原文、原生下载及检查事实。

基线真实显示丢失毫秒与Z，根因是前端生成和Pino解析把显示简写写进原ts字段；当前保留完整原时间，唯一时钟策略只解释明确偏移ISO、按真实毫秒稳定排序，未知时间不推测。行头随当前语言和浏览器本地区域保留毫秒和偏移，原ISO及字段用于详情/复制；现搜索同时使用可见与原始时间。后端原日志、上传/队列、数据库和durable occurrence未变。

22正向数据/transport测试90断言、类型、Node构建、两语言3525keys、renderer/CSS及文档/架构检查通过。真实服务文档11931B、六引用和两完整locale目录均与最终Node构建全部字节一致。真实GPT-6.1 Sol任务17自然消息/15完成工具（10Read、3Bash全部0、2ApplyPatch）；原观测913B、合成对照427B、JSON646B、Markdown3716B，由独立Python aware datetime与当前生产primitive共同验证。六个offset按E/C/A/B/D/F排序，B/D同刻稳定；LOCAL/SUBJECT明确未知。

真实页面覆盖原日志详情、毫秒/原ISO/可见GMT+8搜索、刷新、关闭重开、两语言与恢复中文、真实JSON/报告查看。原生Copy经文档化browser-session clipboard读取，三条完整原ISO/字段精确等于当前生产formatter；不主张其他Windows剪贴板客户端。原生下载913B全部原字节精确，累计93。19+2次准确Sol流均HTTP200/正常EOF，405/406原exec实际0退役、凭据临时副本清理通过；本人614页面关闭后二次inventory无，用户其它页及旧545/530/431未动。

可选NDJSON活跃producer未知；混合offset/未知clock通过真实自然文件任务和纯数据primitive覆盖，不能冒称Pino页面产生过这些格式。原生Tauri、mobile、全部损坏输入和内存压力未验收。重开日志按现行为重置查询，再输入新查询；基线ResizeObserver诊断未见用户失败，不声称console clean。所有完整私有会话/记忆/数据库/凭据/目录及全历史tail留私有scratch。
