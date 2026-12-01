# 通用媒体 TSV 原件阅读与快照证据

本人真实桌面交互并逐张查看截图，没有UI自动化测试或像素断言。

- [原文查找高亮第7行唯一SENTINEL](run418-source-find-sentinel-zh.jpg)
- [英文规范原件弹窗完整原文及本地化控件](run418-canonical-original-reader-en.jpg)

- [原始安全证据包](raw-evidence.zip)与[全部成员清单](raw-evidence-manifest.json)。3基线、7合格最终截图；另2开窗/返回过渡画面保留且不计合格。

真实基线正常Read可读全部原文，但asAttachment重推断媒体造成明确首发MIME冲突；同一generic TSV的文本卡schema拒绝，规范原件弹窗只能下载。修复唯一已知文本分类漏项tsv，Read保留完整首发媒体，以现baseMediaType分类，共用授权原bytes读取和当前执行项目唯一Store writer；图片/PDF直接返回规范附件，删除重复inline往返。

独立新项目真实Sol11自然消息/9工具全部completed，两次Bash0，完整五记录六字段全部原字符串与note嵌入tab/CRLF/引号/Unicode/空串精确一致，qty11/8755分；JSON963B/报告3922B。真实快照完整source和downloadUrl保持generic媒体、322B和原名；已发布的实际服务artifact payload精确相同。本人Find第7行哨兵、GoToLine7、中英文卡复制完整319B解码文本且7CRLF保留；既有解码器移除UTF8BOM，原生Download完整322B含BOM与原件完全一致。中英文规范原件弹窗和卡控件本人逐张查看，已恢复中文。

81个聚焦正向测试475断言、backend/util/overlay类型、Node前端构建、docs/架构/renderer检查通过。实际served文档/六完整资源/两语言目录与最终Node产物全bytes一致。417/418共26准确gpt-6.1-sol流式请求全部200/EOF/readers settled/排空/成对凭据副本清理，两个原exec正常0，所有本人页面实际关闭。63完整生产MessageStore快照及原空会话、128记忆、104原生下载、139canonical和本批10公共文件/两项目Git保持。

范围为Chrome桌面合成UTF8TSV原件。generic保持Source-only，Table仍需显式CSV/TSV媒体；未扩展编码、专业renderer参数准入、目录快照、外部篡改恢复或其它工具data URL协议，未视觉准入nativeTauri/mobile。完整Provider binary wire未留存，旧408clipboard事件根因仍未知。同次调用立即读剪贴板曾看到本人marker，观测完成后取得完整文本；不把动作返回当异步完成。

独立0.1.58发布与全部用户工作区改动保留，本批未发布版本。私有消息、记忆、凭据/模型目录、DB与canonical blob不公开。
