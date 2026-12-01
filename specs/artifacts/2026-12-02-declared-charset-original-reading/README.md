# 声明字符集原件阅读证据

Read 现沿用已有 BOM→声明 charset→UTF-8 策略读取规范附件；原媒体、名称、下载与字节保持。普通无声明本地读取仍严格 UTF-8。

122 项正向测试、688 断言及类型/Node 构建通过。真实基线419保留 Read 的 UTF-8 错误；修复后420共14消息、12工具全部成功，普通 Read 七行、五记录30字段与独立预期精确相同，数量10、金额5695分。两次真实任务共29准确 Sol 流均200/EOF/settled，服务正常退出。

本人逐张查看3基线与7合格最终截图；Find、定位第7行、Table多行字段筛选、Copy完整319B/7CRLF、实际Download原310B、中英切换并恢复中文。首张Go过渡图排除。65完整消息快照及原空会话、132记忆、106下载、143原件资源保持。

- [实际字节与验收原始产物 ZIP](evidence.zip)
- [完整成员清单](manifest.json)
- [普通 Read 七行实图](read-seven-lines-zh.jpg)
- [多行字段筛选实图](table-filter-zh.jpg)

ZIP为明确allowlist，逐成员完整bytes比对；私有凭据、模型目录、完整消息/记忆/数据库和canonical快照留本机scratch。基线419冻结UI旧index未保存，不能确认其与后来共享Node产物完全相同；最终420用独占Node输出并在发任务前实际GET完整index、六资源和两语言目录逐bytes比对。没有UI自动化测试、版本发布或tag。
