# 横向图分类呈现证据

对应[调查规格](../../records/2026-11/2026-11-28-horizontal-chart-labels.md)。**本项未修复，PPTX业务交付未通过**；本目录是根因调查证据，不是成功验收。

- validation-1.png至3.png为三轮真实原生页图，本人全部查看；[稳定桌面预览](baseline-clipped-preview-stable.jpg)实际打开最后一次校验图片，中文类别首字仍被裁。即时截图和稳定截图分开保留。
- [原生布局探针](native-layout-facts.json)证明plotArea.x=0.2实际写入XML而横向标签x仍为45；[输入/值事实](validation-facts.json)记录三份原件完整类别、值和bar方向。set/get/validate与五托管文件核验通过不能替代可读性。
- [固定源与当前发布身份](official-chart-source.json)：锁定1.0.158和官方最新1.0.163仍有半字宽度估计/横向left=5；[运行退出与未完成范围](runtime-retirement.json)明确所缺原生修复。没有更新依赖、改类别/字形、补画图像或创建另一渲染器。
- 原4857服务加入0、18精确Sol流200/EOF、成对副本清理、端口及自有552页退役；23文件/4271旧行/75交付/8输入/原Task与snapshot CSV保持。
- [原字节ZIP](original-bytes.zip)保存实际三原件/声明/HTML/可见消息/输入及检查事实；不保存凭据、1398字节私有配置、完整数据库或上游整份源代码。没有UI自动化或新产品实现，不以模型自述和检查退出包装修复。

后续校正：reference-facts-run180.json的baselineTiming说明曾沿用旧批次178标签，现明确为本批prepare首次启动前快照；真实4271旧行/Task/资源比较结果不变。ZIP保留最初含该旧说明的原字节输出，不回写原始证据。
