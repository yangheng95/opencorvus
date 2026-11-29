# 原生平均金额及单格条件聚合证据

[根因、影响与完整验证记录](../../records/2026-11/2026-11-29-spreadsheet-average.md)。公开组合声明为 `work-artifact-office@10`，应用版本0.1.56、管理OfficeCLI1.0.158不变。

- [基线能力缺口](baseline-facts.json)：公开工具缺少平均聚合，真实模型诚实说明边界，没有伪造交付。
- [最终真实业务](business-facts.json)：同一原CSV、精确GPT-6.1 Sol，八条记录/七笔金额、八个原生公式、五种平均值、两张工作表及两页PDF，实际下载6149B原件/327240B预览与规范字节一致。
- [副本原生重算](recalculation-facts.json)：只修改两项来源值，八个原公式保持且当前结果正确。受影响持久缓存由原生失效；只读get不写缓存。正式原件/下载/CSV保持。
- [聚焦检查](focused-checks.json)：51个计划测试/55断言，真实原生全链177断言、八表118公式，其中25个平均值；两种无定义平均错误合同、类型/文档/架构/资格目录检查通过。
- [隔离运行退役](runtime-retirement.json)：三个原执行句柄均实际加入退出0，37次授权模型流全部正常结束，成对凭据与模型目录删除，旧数据/文件/产物保持，记忆70空闲。

本人逐张查看下方八个资格图和两个最终业务图，并在真实桌面展开查看汇总、明细、完成结果和实际下载。展开窗口的可访问性树曾仍指向内联控件，随后通过真实截图坐标切换实际展开页；不把内联页变化充当展开页验收，独立线索留到下一批调查。

- [基线完成页](baseline-completed.png)、[中间交付页](intermediate234-completed.png)、[最终汇总展开](final235-expanded.png)、[最终明细展开](final235-modal-details.png)、[最终结果](final235-result-desktop.png)
- [跨表汇总与单格](native-review/native-sheet-1.png)、[工时](native-review/native-sheet-2.png)、[字面类型与布尔计数](native-review/native-sheet-3.png)、[金额](native-review/native-sheet-4.png)
- [原生均值](native-review/native-sheet-5.png)、[分类均值](native-review/native-sheet-6.png)、[字面精确条件](native-review/native-sheet-7.png)、[双条件来源](native-review/native-sheet-8.png)
- [业务汇总](business-review/final-page-1.png)、[业务明细](business-review/final-page-2.png)

[原始字节归档](original-bytes.zip)保留白名单中的原件、PDF、只改自有副本的重算产物、实际工具输入输出、原生读回、聚焦日志、早期失败日志、桌面图与核对脚本。外侧文本按仓库换行规范保存；归档内每一项均和执行现场实际字节逐一核对。凭据、完整模型目录、完整请求/推理、私有配置、保护行和全数据库不归档。

未在Microsoft Excel客户端打开或编辑；没有数值来源时均值未定义，真实原生错误仍可见，未转换为0。中间业务成功不能替代修复共享单格根因后的最终验收。本批未修改UI源码或UI自动化测试，也未更新版本或执行发布。
