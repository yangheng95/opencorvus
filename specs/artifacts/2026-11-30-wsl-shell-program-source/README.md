# WSL 系统 Bash 的实测证据

标准系统 `System32/bash.exe` 的外层 Linux Bash 会解析剩余 Windows 命令行。原微软参数规则会提前展开源程序；简单拼接即使最后输出相同，也会改变完整作用域。本批在原生唯一目标准备入口识别系统 WSL 分发，复用现 POSIX 字面参数编码，MSYS 的 `noglob` 仍只归 MSYS。共享文本默认 `WSL_UTF8=1`，保留显式配置与真实诊断，不重写模型命令。

- [规格与完整 Recall](../../records/2026-11/2026-11-30-wsl-shell-program-source.md)：实施前根因、影响、生命周期边界与具体方案。
- [聚焦验证](focused-validation.json)：基线 12 组中 8 组失败；修复后唯一 47 项正向检查、119 断言通过，包括普通/Task、直接/延迟准入、长/短/空源程序、实际退出、两流、现/新运行器恢复与双项目隔离。
- [真实任务](model-task-facts.json)、[实际目标](actual-process-targets.json)：20 条自然消息、18 个完成 Tool、五次真实 WSL Bash 均退出 0；312 字符原样命令的完整 `BASH_EXECUTION_STRING`、字面变量和 CLI 输出精确。
- [独立 CLI 检查](real-cli-facts.json)、[WSL 检查](independent-wsl-facts.json)：Windows/WSL 各六项 Python 测试、四组真实 CSV/JSON/Markdown 组合。模型原文件与最终文件分别保留，仅修正一条测试的无效换行字节假设，未改生产 CLI。
- [本人视觉复核](visual-review.json)：七张实际桌面截图，原程序、独立 stdout/stderr、真实报告文件及中英文控件；已恢复中文并关闭自有页。没有 UI 自动化。
- [物理退出](task-gated-exit-facts.json)、[取消](task-gated-cancel-facts.json)：真实 Task 延迟准入各一次；原 Windows 监管路径使本批唯一 Linux 子进程退出，保留退出码和 settled，无额外终止发行版或用户进程。
- [运行器退休](runtime-retirement.json)：原句柄实际退出 0，22 次准确 Sol 流全部 200/EOF，临时 auth/models 成对清理、61463 端口和自有标签页退休。
- [真实消息读取](post-push-message-reader.json)：28 份完整生产 MessageStore 投影精确；旧数据、原 Git、72 资源、48 下载、三 PDF、52 行自然记忆保持。
- [工具修正](tooling-corrections.json)：保留失败探针和真实拒绝，修复自有 Git/native 部署夹具后重跑原物理验收；不把工具失败当交付。

[原始证据 ZIP](raw-evidence.zip) 包含 180 个成员、1,874,238 原始字节，与临时原文件直接逐成员比较；[清单](raw-evidence-manifest.json) 列出实际成员。可读副本统一换行，ZIP 保留原字节。完整私有消息、记忆正文、数据库、凭据、模型目录及上游 WSL 源码不提交。

范围为实际标准系统 WSL Bash 与已验证的 Windows 桌面共享路径，不宣称未知重命名 wrapper、其它分发位置、Capsule 或任意跨核后台服务已经验收。版本和 schema 不变，没有 Release、tag 或 PR。
