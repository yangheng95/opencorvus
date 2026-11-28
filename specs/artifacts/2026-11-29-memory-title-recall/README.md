# 记忆标题召回：真实证据

- [方案、根因、影响和完整验收](../../records/2026-11/2026-11-29-memory-title-recall.md)。本人实施与验收，无子agent、UI自动化或单独Vite。应用0.1.56，数据格式15，OfficeCLI1.0.158/五文件和依赖保持。
- [基线](baseline-facts.json)：原完整标题仅找到引用该题的后续说明，原交付缺席。[真实迁移](migration-facts.json)/[唯一规范](index-format-facts.json)：217原file/223chunk逐字段保持，14原索引身份/正文/资格保持，第四列为canonical标题派生；177274880B实际14备份内容与完整性核对通过。[暖重启](warm-facts.json)：同14行和同一备份、同标题HTTP200命中。
- [真实模型任务](model-retrieval-facts.json)：精确GPT-6.1 Sol，五自然消息/stop，首个完整标题search直接命中原交付，随后完整get原交付与后续说明；原文/身份、8明细/7数值/17.65、空白/零及历史验证边界准确。独立checker验证5281B原Excel和144380B最终PDF与原发布字节一致；模型本次没有打开附件，不能混称。
- 七张PNG均本人查看：[原基线](desktop-title-baseline.png)、[稳定候选](desktop-title-results.png)、[展开原文](desktop-title-original.png)、[实际提交](desktop-title-model-submitted.png)、[三真实操作](desktop-title-model-operations.png)、[最终答复与边界](desktop-title-model-final.png)、[原身份/链接/明细](desktop-title-model-original-details.png)。候选刚提交时的旧渲染帧已重新观察并替换为稳定画面，未当作通过证据。
- [运行退役](runtime-retirement.json)与三份stream-facts：208/209/210共11精确Sol流均200/EOF、原87182/57695/20620实际退出0；三监听、成对凭据/完整模型目录、自有756/760页退役。4957旧行、23原文件/Git、79公开产物/六表格、九输入/三代码、两Task23引用保持；记忆55/idle/0pending/0dropped。
- 27聚焦正向合同/95断言、原2251实际0；core类型原34509实际0，target15实际迁移checker、docs354/26与architecture20通过。原型/领域/迁移输出在[原字节ZIP](original-bytes.zip)，含实际messages、原生列探针、checkers与运行收据。正文先保持，title-only预览使用真实原题，不把正文首段当命中。
- ZIP是本批明确白名单原文件的原字节归档；外部文本副本统一LF并去尾空白便于审查。数据库/177MB备份、全保护记忆快照、凭据、模型目录、私有配置均不归档。标题改变原生相关度，未增加人为调权或第二索引；语义向量检索、用户Excel客户端及旧独立线索不在本批。
