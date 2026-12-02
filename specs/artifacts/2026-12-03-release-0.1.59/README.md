# 0.1.59 发布证据

对应[发布方案与实际结论](../../records/2026-12/2026-12-03-release-0.1.59.md)。

本目录只保存本轮可公开的源、检查、发布对象与真实验收回执；原凭据、私有消息、数据库及工作区无关差异保存在仓库外或忽略的私有临时目录，不进入提交。当前发布准备验收通过，尚不表示版本已公开。

- [本地资格](local-qualification.json)：16项实际命令、18文件148正向用例/2260断言及真实工作簿967断言；另三文件54用例/115断言，类型和两套生产构建完成。
- [XML旧库基线](xml-baseline.json)：真实Azure消费链两条路径均耗尽8秒预算；固定依赖后相同正向错误合同通过。
- [生成固定点](generated-fixed-point.json)：两遍官方固定版本生成、51个真实前文件字节保持；只证明生成交付固定点。
- [专家团投递](squad-delivery.json)：六个真实不可变ZIP清单与精确index原bytes一致，完整122条目录身份已核对。
- [历史日志保留](history-preservation.json)与[初始发布对象](release-inventory-before.json)：94条先前日志保持、34个先前发布对象待最终复核。

本轮未新增模型请求或应用UI自动化；三张已有真实页面截图的人工复核范围记录在规格，不能冒充本版新截图或全UI回归。

第一正式候选46950747701在原生编译前失败：REST清单未完整发现已创建draft。单源GraphQL修复后的34合同/58断言与真实重复draft错误检查通过，两个未公开/0资产对象及旧tag已精确退休，原34历史对象保持；新正式source尚待固定，当前不能称已发布。

- [失败候选作业图](attempt-1-native-run.json)、[两个真实草稿及发现差异](attempt-1-publications.json)、[旧来源](attempt-1-source-admission.json)。
- [真实生产校验器重复错误](attempt-1-real-duplicate-check.json)和[精确退休204回执](attempt-1-retirement.json)。
- [修复增量资格](publication-fix-qualification.json)：新GraphQL合同、实际服务、地图纯数据6项/15断言、唯一发布mutation拓扑和文档/版本检查。
