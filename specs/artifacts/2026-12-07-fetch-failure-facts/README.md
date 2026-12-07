# Provider 响应前错误事实证据

对应[根因、影响与实施方案](../../records/2026-12/2026-12-07-fetch-failure-facts.md)。当前为实施前真实socket复现，后续仅纳入实际完成的检查、桌面原截图与真实业务证据；不纳入凭据、模型目录或私人原消息。

修复将原流读取的唯一安全transport投影公开供fetch catch复用，补齐同请求fetchError，原throw/Response/reader/retry/Task行为保持。真实已关端口前后复现明确从仅fetch_failed变为TypeError/ECONNREFUSED；固定类别/协议码不携带任意异常正文。旧真实失败原因仍未知，本次真实Provider14请求均HTTP200 EOF。46项正向后端检查164断言及完整types通过。

9张真实桌面原图本人复核，真实CSV任务两publication的整个payload对原工具/Message/GET一致；三原生下载对生产导出全bytes相同，实际输入保持、两个实际脚本CLI分别输出固定三账户六字段全部正确。所有自有页面/服务正常关闭，14消息与全数据库/文件/Git/trace各只冻结一次。凭据、模型目录、私人原消息及请求不归档；没有发布/tag/Release。
