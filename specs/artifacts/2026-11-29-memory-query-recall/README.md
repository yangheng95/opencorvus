# 记忆查询召回调查证据

对应[根因、方案和最终验收](../../records/2026-11/2026-11-29-memory-query-recall.md)。连续汉字使用唯一派生索引/查询边界；原生完整匹配映射回原文，版本14自动保留旧数据升级。30个当前正向合同、core类型、migration registry14、docs354/26和architecture20通过。没有UI自动化；七张真实桌面PNG均由本人查看。

- [原索引词典与失败原因](original-search-facts.json)、[正式chunk/file基线](baseline-query-facts.json)：缺失由原生MATCH的分词边界产生，不是排序或凭据。
- [真实自动13→14升级与备份](migration-facts.json)、[现14行持久格式](index-format-facts.json)、[正常暖启动](warm-facts.json)、[原生能力/性能](current-index-performance.json)。数据库备份保留在隔离数据目录，没有归档；性能为本地独立探针，不能代替端到端。
- [真实首轮宽查询及两原文读取](model-retrieval-facts.json)、[业务checker](check-model-retrieval.py)、[迁移checker](check-migration.py)：五自然消息/stop，首个完整宽查询直接命中，get原交付及后续交接说明。原Excel5281B/最终PDF144380B身份与原件保持，8/7/17.65及核验边界准确。
- [原无结果实页](desktop-query-baseline.png)、[同查询候选](desktop-query-candidate-results.png)、[准确原文展开](desktop-query-candidate-original.png)、[短词“结算”](desktop-query-candidate-short.png)。
- [模型实页提交](desktop-query-model-submitted.png)、[真实三工具操作](desktop-query-model-operations.png)、[结果及边界](desktop-query-model-final.png)。原文、用户/模型消息和标题均保留真实内容。
- [退役与旧数据保护](runtime-retirement.json)、[205流](stream-facts-run205.json)、[206流](stream-facts-run206.json)、[207流](stream-facts-run207.json)：11精确流200/EOF、原91873/27490/72133实际exit0，三个监听/成对凭据模型目录/两页退役，4935旧行等保持，host正常上下文54/idle。
- [61份原字节证据](original-bytes.zip)：含完整自然消息、检查器输出及调查探针。词汇展开和32词snippet仅为已淘汰调查方案；最终摘录为完整原生highlight与原文区间。直读文本仅规范化换行/尾空白，ZIP保留原字节。凭据、模型目录、私有配置、数据库和全保护记忆快照未入包。

只对上述实际功能和原件身份宣称验收。未启动Microsoft Excel客户端，其他文字脚本及标题字段召回未扩大。提交推送以实际Git核对为准。
