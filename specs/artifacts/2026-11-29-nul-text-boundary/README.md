# 文本空字节完整边界证据

对应[根因、方案与实测记录](../../records/2026-11/2026-11-29-nul-text-boundary.md)。真实Sol基线准确发现实际NUL，但旧Read错误宣称文本成功，与同原件File只读二进制合同不一致；候选按真实偏移4383显式失败，合法字面转义原样返回。

十张桌面截图均由本人通过原生页面交互获得并查看：251-result/source-a/source-b为基线；252-result/error-detail/source-b/source-a-download为中间候选；253-result/source-b/source-a-download为最终重验。候选A下载使用保留的自然基线来源，未为失败读取伪造来源。

后台101项/469断言与真实生产模块Node探针33项通过。251/252/253-facts及business-facts核对实际模型工具结果、原件/下载精确字节；stream-facts与runtime-retirement保存18实际EOF和一个中间fetch_failed、正常退役与失败后真实重跑。中间运行器把fetch_failed当待结束而退出1，其分类器已按审计器全部状态修复，drain-check-facts保留验证。最终原77272退出0/六流EOF；final-memory-facts核对持久revision85/idle，早期organizing快照保留。original-bytes.zip保留所列截图、事实、两个自有原件、有限工具输出、探针/检查器/日志的实际原字节，归档外文本只规范仓库换行。不含凭据、模型目录、完整模型请求、推理全文、数据库或完整消息备份。

保留边界：业务语义/历史损失不由文本准入认证；frontend-design附件原有200000字节截断/非严格UTF-8展示另行调查。

对应[调查、指标及实施前方案](../../records/2026-11/2026-11-29-nul-text-boundary.md)。当前建立真实基线，尚未修改产品或宣称验收完成；仅保留实际原件/工具结果/正向检查及本人查看的截图，凭据、完整模型目录、数据库和完整请求/推理不进归档。
