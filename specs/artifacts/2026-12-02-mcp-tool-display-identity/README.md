# MCP 工具执行显示证据

真实开发 `/ui` 的旧业务 Task 执行记录：修复前工具行显示编译别名，最终中英文能先看见 navigate/screenshot，完整规范引用位于详情，原始 Provider 名称、输入和输出仍可读取。

- [修复前原生截图](before-tool-identity.jpg) / [最终中文原生截图](after-tool-identity.jpg)
- [原始证据 ZIP](evidence.zip) / [成员字节清单](manifest.json)
- [根因、边界和验收记录](../../records/2026-12/2026-12-02-mcp-tool-display-identity.md)

ZIP 保留本人看过的修复前、被退回的长引用标题候选、最终中英文、原始输入及恢复中文截图；被退回的候选不是通过证据。真实 HTTP conversation 读取覆盖原 15 个 MCP 调用及其中 4 个 deferred 大结果，逐一完整 Part 与冻结的原始生产状态相等。9 个实际 UI 资源与最终独占构建完整字节相等。39 个聚焦非 UI 正向测试/355 断言通过，没有新增、修改或运行 UI 自动化测试。

3 个无凭据只读服务均原启动进程退出 0、实际模型请求 0；旧 baseline 专用标签因控制绑定失效仍可能保留，服务已停止，未操作用户 Gmail 窗口。最终专用页已关闭。没有规范身份的 pending/running/error 仍显示真实 wire 名称；原始输入展开后的侧栏横向偏移是后续调查线索，未宣称修复。本批不重开或修改已冻结的模型任务，不复制凭据。
