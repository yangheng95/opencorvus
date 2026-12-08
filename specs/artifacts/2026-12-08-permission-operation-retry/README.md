# 授权计数与断线复核证据

对应[调查、根因与方案](../../records/2026-12/2026-12-08-permission-operation-retry.md)，[公开证据包](./evidence.zip)。

真实单次授权历史原先显示英文 `1 operations`；现复用现有单复数翻译和本地化数字，实际页面显示 `0 operations`、`1 operation`，中文0/1保持正确。独立可见Chrome窗口中原生Send、Allow Once、原命令和完整成功过程均本人复核，21张未修改的原JPEG逐张查看。包内manual-ui-review列明每张文件及裁切/阶段限制。

两隔离源各6准确GPT-6.1 Sol流式HTTP200/EOF、4逻辑done、6完整消息，observer/source正常退出与health200顺序均通过，临时凭据/模型目录副本已成对清退。完整SQL/文件/Git/trace/消息私有只读保全，公开包排除凭据、模型目录、完整消息、数据库和SSE。没有UI自动化测试、额外代理、版本或发布动作。

断线时连接范围失效会隐藏权限记录，因此原Message读取错误/重试分支没有复现，本批未修改该提示，未将其写成通过。多操作数量不在本批实际覆盖范围。

![修复后的英文单条记录](./after.jpg)
