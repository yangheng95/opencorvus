# 启动项目作用域证据

- [Recall、真实根因、共享入口审计与唯一修复](../../records/2026-12/2026-12-03-startup-project-scope.md)
- [基线最终乙页面](before.jpg)
- [相同甲偏好前提下的候选乙页面](after.jpg)
- [完整真实HTTP与私有原件证据](evidence.zip)

两张最终画面都选中乙；不能靠最后截图发现或排除启动早读。真实基线在保存甲项目后，新页面明确打开乙会话，却先向甲读取expert-squad/catalog、search、inspect、mission-skill/catalog和chat/capability，随后才恢复乙。候选重新通过真实UI保存甲，另开无locatorHome验证甲确实恢复，再由新页明确打开乙，以上五类真实请求均使用乙目录。截图由本人真实交互后查看；HTTP观察只转交原Server.App.fetch和记录method/path/directory/结果，不替换handler、路由、body或响应，无UI自动化。

修复唯一冷加载事实：savedDirectory仍保留完整持久偏好，runtime directory由现普通location/default owner接受；没有额外gate、延时、配置或模型流程限制。54项正向非UI服务测试/182断言通过仓库声明runner，包含保存事务/locale/ABA与作用域；types、renderer、正常开发/ui的Node构建通过。前两观察器因精确模型投影前提不足启动失败且原实际1保留；最终baseline/candidate均原actual0、0模型/0消息/0Task、两项目一真实空Session，成对凭据副本退役及源bytes保持。目录与凭据内容不进入此归档。

Task/Mission及offline-first reconnect有共享读取/各导航/执行隔离代码审计，未新增这些入口的真实桌面或模型执行验收，不称全路径E2E通过。没有版本、Release、tag、PR、额外分支、worktree或Codex子agent。当前自有52885所有页面已关闭；此前Debugger unattached的59089源页没有复用或操作。
