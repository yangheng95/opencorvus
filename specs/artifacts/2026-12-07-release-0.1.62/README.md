# 0.1.62 发布证据

[方案与 Recall](../../records/2026-12/2026-12-07-release-0.1.62.md)。冻结产品来源为82cd5cf，后续归档提交不改变该来源。

- [本机准备资格](preparation-qualification.json)：235项聚焦正向检查、1655断言；依赖图保持、官方audit零漏洞、98版双语日志、97旧版本保留。
- [原macOS失败与目标平台复核](macos-failure-analysis.json)：修复逐文件冷下载的依赖所有权，保留原期限及共享进程横审。Mac两份原checker现已通过，历史OfficeCLI无输出底层原因仍未知。
- [完整同源三平台CI](final-ci-qualification.json)：准确来源，三平台各869文件、浏览器准备、归档与其它作业全部通过。
- [初始唯一草稿owner](prepare-owner.json)；[完整交付结果](release-result.json)、[原生run](native-run.json)、[准确配对官网run](website-run.json)、[Intel实际编译](intel-proof.json)。
- [编译Office资格](compiled-office-qualification.json)：三个profile各8份真实生命周期/校验/交付回执，不代表全部Office兼容性或真实模型验收。
- [公开资产与更新通道读回](public-readback.json)；[18项公开下载响应](public-downloads.json)；[实际下载Windows包](published-cli-asset.json)。
- [发布前库存](release-inventory-before.json)、[发布后库存](release-inventory-after.json)、[历史保留与退役事实](cleanup.json)：37旧对象保留、新增唯一v0.1.62，本轮没有失败版本对象。
- [人工双语日志复核](manual-review.json)、[隔离运行及正常关闭](published-ui-runtime.json)、[操作诊断](operator-diagnostics.json)。同目录PNG均为实际原图，逐张人工查看，不是截图基线或自动断言。

根CHANGELOG、公开GitHub、官网中英文及实际下载包内设置日志均已验证。first-run为realProvider=false；本机仅复核自有空库的随包Web界面，没有安装MSI/NSIS或使用真实模型。原始日志和完整工作区备份仅保存在本机.scratch/release-0.1.62/，不提交凭据或私有业务内容。
