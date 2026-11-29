# 原生工作簿记录计数证据

对应[调查与修复](../../records/2026-11/2026-11-29-spreadsheet-record-count.md)。本批加入正式原生COUNTA，并修复汇总先于来源时的作者写入顺序；真实任务从无法交付、候选读回失败到最终完整交付均有事实。

- [原工具能力缺口](baseline-capability-gap.png)、[候选读回失败](candidate-forward-readback-failure.png)、[最终完成](candidate-completed.png)、[实际汇总](candidate-expanded-summary.png)、[实际八条明细](candidate-expanded-detail.png)均为本人查看的原生桌面截图。失败图内离线提示来自截图前主动退役自有服务。
- native-review下八张最终资格页图，business-review下两张真实业务页图均已人工查看；[业务事实](business-facts.json)验证21公式与持久缓存、8/7/17.65、两表顺序、真正下载5889B XLSX/172651B PDF的不可变身份；[编辑重算](business-recalculation-facts.json)覆盖两个独立编辑阶段的42原生计算值。
- [原生写入顺序根因](native-ordering-facts.json)保留相同来源/公式在两种写入次序的明确读回和持久缓存；[能力边界](native-capability-facts.json)记录空文本写入及混合COUNT的实际探针结果。正式COUNTA仅接受非空字面文本、数字、布尔和null，空文本返回具名错误；原SUM/COUNT仍仅数字/null。
- [聚焦检查](focused-checks.json)：53计划测试/57断言、汇总第一的真实8表全链/55断言、21缓存、类型原句柄退出0、当前文档/矩阵；[退役事实](runtime-retirement.json)及三个stream-facts记录31精确Sol流全部HTTP200/EOF、服务/自有页/成对凭据与模型目录退役，5179旧行/23文件/原任务和记忆63 idle保持。

original-bytes.zip包含上述原图/原始文本及白名单内的原生XLSX/PDF、原计划/原生读回/两轮编辑、实际Provider作者声明、聚焦checker和日志。外置文本仅规范仓库行尾，ZIP逐成员核对实际scratch原字节。中间提交/定位截图只入ZIP；没有凭据、模型目录、全数据库、受保护行、私有配置、完整模型请求或不透明Provider推理。未使用Microsoft Excel客户端编辑、未验收编辑副本渲染；模型实际读验证PDF，未观察到单独PNG读取。
