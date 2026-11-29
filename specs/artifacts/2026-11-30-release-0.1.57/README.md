# 0.1.57 发布证据

[方案与结果](../../records/2026-11/2026-11-30-release-0.1.57.md)；[公开下载](https://github.com/yangheng95/opencorvus/releases/tag/v0.1.57)。版本日期为上海时间 2026-11-30，唯一产品来源 `b8bc58469c9039527094555b923bb683a2ca4fe4`。正式原生与准确配对官网首次成功，共 1901 秒（31 分 41 秒），低于原一小时期限。

## 运行与公开交付

- [完整发布结果](release-result.json)：正式 [46293003017](https://github.com/yangheng95/opencorvus/actions/runs/46293003017) 的原创建/截止、23 成功/6 条件跳过、13 条真实首次运行/重启回执和五平台安装包校验；[完整原生作业](native-run.json) 保留实际状态。
- [配对官网作业](website-run.json)：[46295393091](https://github.com/yangheng95/opencorvus/actions/runs/46295393091) 八项成功。发布结果保存唯一发布者返回的编号、准确父运行、实际产品来源解析和原子激活日志。工作流定义在后续主线 49cb102d9，部署产品仍为 b8bc58469，不混入后续产品变更。
- [准入所有者](prepare-owner.json) 对应同源标签、正式运行及初始零资源草稿 462552738；[公开读回](public-readback.json) 核对其最终 29 项资源、根日志双语原文、28 个校验条目与真实上传对象摘要、五平台稳定更新及官网规范清单。
- [实际下载入口](public-downloads.json)：18 个公开入口跟随实际重定向均返回 HTTP（超文本传输协议）200。没有用源码摘要或自行重算期望值替代功能验收。
- [发布前对象](release-inventory-before.json)、[发布后对象](release-inventory-after.json) 与[候选结算](cleanup.json)：原 32 个对象身份、标签、状态、日期保持，新版后共 33 个；历史 92 条实质日志保持，新版共 93 条。本轮只有一个正式候选，首次成功，没有失败发布对象需删除。

## 本地检查与原生缓存

- [最终本地准入](local-qualification.json)：完整后端 31 文件 489 通过/1 包根目录条件跳过，纯服务 172、根合同 125、附件补充 23，共 809 通过/1 跳过；另有四种 PDF（便携文档格式）解析工作进程各 12 案例/107 断言及真实三页原件检查。冻结安装与真实审计、生成/八项类型、双语/样式、前端和官网生产构建、文档/架构/租约检查通过。
- [历史准备检查](preparation-checks.json) 是准备提交阶段的真实中间回执，当时最终完整后端仍待完成。它保留两个历史失败及待验事实；最终通过状态看上一条，不能倒写历史准备结果。
- 两个过期后端夹具分别遗漏严格结构中的可空列宽、完整 Office（办公文件）问题列表及当前 HTML（超文本标记语言）文档渲染输出。最终按当前生产合同修复夹具，原完整 31 文件复核通过；没有生产旁路、放宽校验或界面自动化。
- [Intel 预检](intel-preflight.json) 首次成功耗时 1059 秒（17 分 39 秒）；[依赖缓存](dependency-caches.json) 保存初始缺失和新对象真实输入。[正式 Intel 证明](intel-proof.json) 显示正式作业实际命中 Bun/Rust 缓存后重新原生编译、首次运行及验证，不复用预检产品。
- [普通持续集成状态](ci-admission.json) 保存同源验证/审计/客户端服务成功及三个全量后端作业取消事实。主线被后续推送替代的三个作业没有完成，不宣称普通三平台全量通过；正式发布矩阵是独立的冻结来源验收。

## 真实页面人工复核

以下七张图片由真实页面截取后亲自查看，没有运行或新增界面自动化测试。官网全页及设置页全部分类、正文和四项限制可读，两语言的日期、版本与根日志一致，无截断或重叠；设置英文按上/中/末三图、中文按上/末两图覆盖完整滚动区域。

| 页面 | 实际截图 |
| --- | --- |
| 官网中文整页 | [website-zh-CN.jpg](website-zh-CN.jpg) |
| 官网英文整页（通过语言链接切换） | [website-en-US.jpg](website-en-US.jpg) |
| 实际公开包英文设置上部 | [published-settings-en-US-top.jpg](published-settings-en-US-top.jpg) |
| 实际公开包英文设置中部 | [published-settings-en-US-middle.jpg](published-settings-en-US-middle.jpg) |
| 实际公开包英文设置末部 | [published-settings-en-US-end.jpg](published-settings-en-US-end.jpg) |
| 实际公开包中文设置上部 | [published-settings-zh-CN-top.jpg](published-settings-zh-CN-top.jpg) |
| 实际公开包中文设置末部 | [published-settings-zh-CN-end.jpg](published-settings-zh-CN-end.jpg) |

[实际公开 Windows 包](published-cli-asset.json) 下载 146475460 字节并核对真实上传对象完整性，启动该包的 0.1.57 可执行文件；[空实例身份](published-ui-runtime.json) 与[结算](published-ui-settlement.json) 保存准确进程树、端口及正常关闭 200/进程退出/端口释放/该实例根目录删除。本人浏览器页面均已关闭。实例使用五分钟上限、无凭据转移、未提交消息或目标、零模型请求预算；请求传输未计量，不将预算写成已测请求数量。

## 限制与未满足项

- [早期失败测试诊断目录](local-test-settlement.json) 的精确清理在执行前被自动审批拒绝，仅返回“blocked by policy”（策略拦截）。删除未执行、未改用其它接口删除，两份诊断目录保留；原检查器已报告物理/输出结算。这与后来已正常退休的随包复核实例是不同资源，不宣称所有临时目录已清除，不影响公开产物。
- 本地共享工作区的领域检查与原生冻结来源证明分别记载。局部注入运行器只能证明局部合同；原生首次运行/重启使用 realProvider=false（未调用真实模型服务），本轮不证明所有模型、自然外网过载、所有 Office 客户端或极大文件场景。
- 数据库 13→15 自动备份迁移并保留数据，升级后刷新旧标签；混用旧版并发编辑未单独验收。Office 原生编辑动态数组缓存仍可能过期，检查器拒绝这类副本；macOS 仍临时签名且未公证。完整用户影响与其它范围见对应根日志和公开发布页。
