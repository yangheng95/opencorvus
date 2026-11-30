from pathlib import Path
import json,zipfile
s=Path(__file__).parent;o=s.parent/'opencorvus-iteration-20261130-code-review-workflow';r=Path('D:/myhexin-local/opencorvus');a=r/'specs/artifacts/2026-11-30-partial-patch-review';a.mkdir(exist_ok=True)
def read(base,name):return json.loads((base/name).read_text(encoding='utf-8'))
for suffix in ['runtime.json','process.json','ui-frozen-facts.json','code-frozen-facts.json']:(s/('run335-'+suffix)).write_bytes((o/('run335-'+suffix)).read_bytes())
for prefix in ['facts-','public-facts-','reference-facts-','stream-facts-']:(s/(prefix+'run335.json')).write_bytes((o/(prefix+'run335.json')).read_bytes())
names=['partial-project.json','collaboration-formatter.mjs','collaborator.mjs','stage-ready.json','collaborator-done.json','collaborator-source-before.txt','collaborator-source-after.txt','collaborator-original-handle.json','collaborator-join.json','freeze-task.py','partial-task-facts.json','run335-error-part.json','run335-bounded-error-part.json','run335-error-progress-facts.json','focused-validation.json','visual-review.json','runtime-retirement.json','verify-protected.py','protected-facts.json','verify-messages.ts','post-push-message-reader.json','archive.py','run335-task-prompt.txt','run335-original-handle.json','run335-join.json','run335-tab-retired.json','partial-tests-fixed.log','core-tests.log','overlay-tests.log','overlay-tests-fixed.log','core-typecheck.log','overlay-typecheck.log','i18n.log','docs.log','architecture-index.log']
names += ['run335-'+suffix for suffix in ['runtime.json','process.json','ui-frozen-facts.json','code-frozen-facts.json']]
names += [prefix+'run335.json'for prefix in ['facts-','public-facts-','reference-facts-','stream-facts-']]
names += [screen['file']for screen in read(s,'visual-review.json')['screens']]
names += [p.relative_to(s).as_posix()for folder in ['project-before','partial-project-after']for p in (s/folder).rglob('*')if p.is_file()]
assert len(set(names))==len(names)
raw_only={'stage-ready.json','collaborator-done.json','run335-error-part.json','run335-bounded-error-part.json','run335-error-progress-facts.json','collaborator-source-before.txt','collaborator-source-after.txt','core-tests.log','overlay-tests.log'}
members=[]
with zipfile.ZipFile(a/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as z:
 for name in names:
  raw=(s/name).read_bytes();z.writestr(name,raw);members.append({'name':name,'bytes':len(raw)})
  if name.startswith(('project-before/','partial-project-after/'))or name in raw_only:continue
  dest=a/name;dest.parent.mkdir(parents=True,exist_ok=True)
  if name.endswith('.jpg'):dest.write_bytes(raw)
  else:dest.write_text('\n'.join(line.rstrip()for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf-8',newline='\n')
with zipfile.ZipFile(a/'raw-evidence.zip')as z:
 for member in members:assert z.read(member['name'])==(s/member['name']).read_bytes()
manifest={'members':members,'bytes':sum(x['bytes']for x in members),'identity':'direct byte comparison to original scratch members; private complete messages/hydration/memory/database/auth/catalog excluded'}
(a/'raw-evidence-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
facts={'status':'passed','members':len(members),'originalBytes':manifest['bytes'],'desktopScreens':7};(s/'archive-facts.json').write_text(json.dumps(facts,indent=2)+'\n',encoding='utf-8')
(a/'README.md').write_text('''# 失败补丁的已完成比较证据

上批run334实际首节写成后第二源冲突，但错误Tool无files、Review只见后次成功交接比较；保持该历史事实，没有反填。

本批用原ctx.metadata累计发布真正完成写入/格式化/读回的节；失败/取消后既有进度事实和错误outcome自然保留。Full/bounded、行内Tool与Review共享唯一原始Part；大型error沿现4KiB deferred协议携带已观察身份，完整failure与比较经原完整性合同读取。未知当前节副作用不冒充已完成记录。

85项聚焦正向非UI检查591断言通过，覆盖四种前缀、普通会话/原生Task、冲突/取消、重开，以及传输和原比较服务。最初新夹具的undefined/JSON重开断言、过小deferred示例已按当前真实协议修正并重跑，失败日志保留在原始ZIP；没有修改正确存储或保留旧协议。核心与前端typecheck、两语言3480键、正常Node Vite75秒与renderer1/1、文档354操作/26组及20架构索引通过。无UI自动化。

run335为新项目、新真实Sol会话17完整消息、14成功Tool/1预期源冲突；独立Node协作者真正把交接源62改为105字节，模型重读后仅修改剩余状态，原补充保留。失败Part实际留下阶段9456→9456字节+1/-1比较，成功重试交接105→105字节+1/-1；其22,195字节完整错误状态投影为1,396字节，原Part完整性/端点和唯一持久progress/failed outcome均核对。配置等其余四文件原字节及原Git精确保持。

七张本人真实桌面截图分别复核中文失败前缀、两文件Review、完整原版本末行161、交接真实补充、磁盘当前文件、英文标签/错误，以及重载后的原比较。两语言产品文字随当前界面语言，文件/用户/模型原文保留真实内容。恢复简体中文并关闭唯一自有验收tab；原服务3462/3df678与协作者56137/1d9a1e实际退出0，19条准确gpt-6.1-sol流全部200/EOF，配对临时凭据与模型目录、50977端口退休。

旧22完整MessageStore快照精确保持，新17消息另冻存；原23文件7601行/103作品、Task23行59字节CSV、42旧记忆、Code7/rename5/source6及各Git、72资源/46下载/三参考PDF均精确保持。本项目六文件和两自然记忆独立冻存。完整私有会话、hydrate、记忆正文、数据库、凭据与模型目录不提交。

raw-evidence.zip逐成员与scratch原件直接比字节。真实输入、实际项目、原错误端点/进度事实及最初失败checker日志仅留ZIP，避免Git行尾处理改变原证据；其余文本有归一的可读副本。未宣称多文件事务、当前节全部副作用已知、历史记录修复、跨进程CAS、Linux Capsule、移动端或发布/安装包验收。
''',encoding='utf-8')
print(json.dumps(facts))
