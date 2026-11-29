# 编辑器查找大小写与原文定位证据

对应[根因、实施及验收记录](../../records/2026-11/2026-11-29-editor-case-search.md)。修复真实原文含ΟΣ而默认查找同串失败的问题：共享编辑器扩展向现有CodeMirror（代码编辑器库）文字游标配置唯一Unicode（统一字符编码）简单折叠，保留用户查询、NFKD（兼容分解）、原始UTF-16（16位转换格式）区间及原生搜索模式。

[原字节归档](original-bytes.zip)含46项2558894B；可读文本副本统一LF（换行符），归档保留实际运行原字节。19张原生桌面截图全部本人逐张查看，其中17张为完成状态；两张中间绘制帧单独保留，不能替代稳定画面。凭据、完整模型请求/思考/消息、数据库和受保护旧输入不入归档。

| 实际页面证据 | 结果 |
| --- | --- |
| [基线大写](run271-baseline-uppercase.png)、[普通小写](run271-baseline-medial.png)、[词尾小写](run271-baseline-final.png)、[敏感大写](run271-baseline-case-sensitive.png) | 默认ΟΣ/ος漏匹配，οσ及敏感ΟΣ定位原文 |
| [修复大写](run272-uppercase.png)、[普通小写向前](run272-medial-previous.png)、[词尾完整词](run272-final-whole-word.png) | 三种查询定位同一原ΟΣ |
| [完整原文范围](run272-original-range.png)、[敏感模式](run272-case-sensitive.png) | İ/表情位置准确，精确模式保留 |
| [原生正则](run272-regexp.png)、[中文错误](run272-invalid-regexp.png)、[字面符号](run272-literal-symbols.png) | 捕获模式、非法输入反馈和恢复均实际操作 |
| [临时替换](run272-replacement-draft-settled.png)、[撤销](run272-replacement-undone.png) | 本人未保存草稿替换并撤销，原112B磁盘不变 |
| [只读代码](run272-readonly-code-settled.png)、[差异原文](run272-diff-original.png)、[差异建议](run272-diff-modified.png) | 模型自然生成作品，三个独立查询均实际命中 |

中间帧：[替换绘制途中](run272-replacement-draft.png)、[只读代码输入途中](run272-readonly-code.png)，分别以后缀settled的图作为验收。

[检查收据](checks.json)记录12个非界面真实文字算法用例3042正向断言；[Node安装入口](installed-node-facts.json)记录ESM（模块）/CJS（通用模块）各3024实际游标、共1512官方映射；[实际包差异](installed-index.js.diff)及其它三个同名前缀差异确认旧补丁保持，[补丁安装收据](dependency-patch-facts.json)和[实际加载版本](served-ui-facts.json)证明安装/构建身份，不能代替视觉。

[业务核对](business-facts.json)保存29自然消息/前25完整对象、7真实Read（读取）和两次自然作品发布的事实；[只读代码公开内容](art_g0VcMwEGD006gEagBANs-public.json)、[审核差异公开内容](art_g0VcMwFsW00iS2Cwqa1S-public.json)核对四行及仅第三行建议。模型作品省略原文件末尾LF，不宣称是原字节文件副本。[本批输入](owned-input.txt)保留精确112B原件。

[基线流](stream-facts-run271.json)、[候选流](stream-facts-run272.json)共11次准确gpt-6.1-sol流式请求，全部正常结束；[退役收据](runtime-retirement.json)确认原服务执行句柄实际退出0、两自有页和端口/成对凭据目录退役、本人输入创建身份与原字节后精确退役、记忆99空闲0/0、6854旧行/23文件/93作品/两完成任务23关联行59B原CSV（逗号分隔数据）及九旧输入三代码保持。

边界：正则继续采用JavaScript原生语义；文本附件与Notebook（笔记作品）通过同一共享实现覆盖，本批没有分别实页操作。未更新版本、创建发布或改数据库结构。
