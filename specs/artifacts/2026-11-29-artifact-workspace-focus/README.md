# 模型筛选键盘入口及预览复核证据

[调查、根因和方案](../../records/2026-11/2026-11-29-artifact-workspace-focus.md)。本批真实产品修复是模型筛选输入缺少方向键到结果的交接；复用现SearchField/结果导航/Listbox，没有改模型选择数据流。

- [人工桌面复核](ui-review.json)：修复前Down停在搜索，修复后首/末/单项可进入真实模型项，Enter选择当前Sol，空结果留在输入。
- [基线缺口](baseline-model-arrow.png)、[候选首项](candidate-first.png)、[候选末项及滚动](candidate-last.png)、[候选空结果](candidate-empty.png)
- [稳定展开预览](baseline-expanded-settled.png)、[键盘实际第二页](baseline-keyboard-next.png)、[关闭后保留第二页](baseline-inline-return.png)：未复现预览双状态，未改预览代码。
- [旧真实消息及交付保持](history-facts-run237.json)、[辅助检查](focused-checks.json)、[隔离退役](runtime-retirement.json)
- [基线精确流](stream-facts-run236.json)、[候选精确流](stream-facts-run237.json)：四次精确Sol预检全部正常结束，成对凭据/目录清理；未新增业务模型任务。

[原始字节归档](original-bytes.zip)保留上述白名单图/事实及对应原生可访问性观察、类型/构建日志和核对脚本，每项与现场实际字节核对；外侧文本按仓库换行规范保存。人工桌面交互和截图是UI验收；接口/数据脚本只证明消息、模型身份、公开原件和保护事实。未新增、修改或运行UI自动化测试。

当前真实目录为一个Provider、12个模型，桌面验收语言中文；两语言资源均检查。没有判定预览或Escape为产品根因，也未修改这些路径。凭据/模型目录、完整请求/推理、私有消息/配置、保护行和数据库不归档。应用0.1.56/数据库15/运行时1.0.158保持，未执行发布。
