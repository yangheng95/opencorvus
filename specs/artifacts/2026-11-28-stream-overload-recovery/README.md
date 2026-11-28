# 流式过载恢复证据

对应[共享机制调查与实现](../../records/2026-11/2026-11-28-stream-overload-recovery.md)。仅在尚无输出或副作用时恢复明确的启动过载；原诊断、部分消息与工具事实保持。

- `original-provider-error.json`、`original-activity-facts.json`：真实183故障及不可变活动事实，物理前缀未留存。
- `overload-before-accepted.txt`与`overload-after.txt`：真正SDK/本地HTTP流的修复前失败与恢复合同；前三次前缀调查日志一并保留。当前测试通过消费者确认启动后释放错误，避免时间竞争。
- `focused-processor.txt`：51项/140断言通过；`core-typecheck-final.txt`与文档/架构检查记录。较早失败记录保留，不包装为成功。
- `real-code-facts.json`、`real-task-facts.json`与`delivered-code/`：真实Sol编程任务15条消息/14个成功活动、三个新增文件、实际运行及独立10项测试、真实六笔17.65和6个额外输入/错误合同。
- `ui-*.png`：本人真实桌面操作和人工查看的运行、生成、交付及说明预览截图；没有UI自动化。说明链接已从完成消息真实打开。
- `facts-run185.json`、`public-facts-run185.json`、`reference-facts-run185.json`：23文件/4465旧行/76公开产物/6表格/8输入/2完成Task/23引用/59字节CSV保护。
- `stream-facts-run185.json`、`runtime-retirement.json`：17次精确Sol流式请求、原服务2874加入退出0、排空、成对副本清理、端口和专用578页退役；最终5原生受管文件验证。

本次真实正常任务未自然遇到外网过载，外网故障恢复仍未复现；本地SDK恢复合同与真实正常任务成功分开报告。未新增Task/Mission或重启故障端到端。`original-bytes.zip`保留上述日志/截图原字节及独立检查脚本、可见消息与任务输入；直接文本文件只规范末尾空白。归档不含凭据、私有配置、完整数据库或隐藏模型内容。无版本/依赖/数据库变更。
