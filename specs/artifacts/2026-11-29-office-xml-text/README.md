# Office 文本字符调查证据

配套[根因与实施记录](../../records/2026-11/2026-11-29-office-xml-text.md)。唯一Office文本字符校验覆盖三格式，保留PowerPoint原生软换行；221项正向后端测试和实际原生作者/包检查通过。

- 六张真实桌面截图已由本人查看，涵盖真实任务开始、Word/PPT/Excel展开及最终交付。PPT首张旧画面另有stable截图纠正。
- business-facts.json核对22条自然消息、20次工具操作、三原件与实际UI下载原字节、原始OOXML正文和三个最终预览；native-facts.json核对六字段错误和九原生原件。
- stream-facts-run262.json和runtime-retirement.json核对24个准确Sol流、原执行退出0、成对凭据目录与监听退役、6505旧行/88旧产物和旧文件/任务保持。
- original-bytes.zip保留原始截图、实际探针/输入输出、合法原件和明确失败原件、聚焦检查日志及脚本。没有凭据、模型目录、数据库、完整模型请求/推理或浏览器用户目录。

未达成项：固定OfficeCLI1.0.158将Excel CR/CRLF统一写成换行；现作者正确阻止不符输入的原件发布，失败输出保留用于下一批根因处理。font-FFFE的原生io_error更深原因未知。未宣称Office客户端和所有字体显示一致。
