from pathlib import Path
import json,zipfile
s=Path(__file__).parent;r=Path('D:/myhexin-local/opencorvus');a=r/'specs/artifacts/2026-11-30-patch-source-revision'
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
names=['repro.test.ts','baseline-source-outcomes.json','source-project.json','project-formatter-config.json','collaboration-formatter.mjs','collaborator.mjs','stage-ready.json','collaborator-done.json','collaborator-source-before.txt','collaborator-source-after.txt','collaborator-original-handle.json','freeze-task.py','source-task-facts.json','configuration-first-real-read-text.txt','configuration-at-final-freeze.json','focused-validation.json','visual-review.json','runtime-retirement.json','verify-messages.ts','post-push-message-reader.json','archive.py','run334-task-prompt.txt']
names += ['run334-'+x for x in ['runtime.json','process.json','original-handle.json','tab-retired.json','ui-frozen-facts.json','code-frozen-facts.json']]
names += [p+'run334.json'for p in ['facts-','public-facts-','reference-facts-','stream-facts-']]
names += [x['file']for x in read('visual-review.json')['screens']]
names += [x.name for x in s.glob('input-*')if x.is_file()]
names += [x.relative_to(s).as_posix()for x in (s/'source-project-after').rglob('*')if x.is_file()]
assert len(names)==len(set(names));members=[]
with zipfile.ZipFile(a/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as z:
 for name in names:
  raw=(s/name).read_bytes();z.writestr(name,raw);members.append({'name':name,'bytes':len(raw)})
  if name.startswith(('input-','source-project-after/'))or name in ['configuration-at-final-freeze.json','collaborator-source-before.txt','collaborator-source-after.txt']:continue
  p=a/name;p.parent.mkdir(parents=True,exist_ok=True)
  if name.endswith('.jpg'):p.write_bytes(raw)
  else:p.write_text('\n'.join(line.rstrip()for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(a/'raw-evidence.zip')as z:
 for m in members:assert z.read(m['name'])==(s/m['name']).read_bytes()
manifest={'members':members,'bytes':sum(m['bytes']for m in members),'identity':'direct byte comparison with each original scratch member; private messages, memory bodies, database, credentials/catalog excluded'}
(a/'raw-evidence-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(s/'archive-facts.json').write_text(json.dumps({'status':'passed','members':len(members),'originalBytes':manifest['bytes'],'desktopScreens':4},indent=2)+'\n',encoding='utf8')
(a/'README.md').write_text('''# 多文件补丁源版本完整性证据

生产工具基线在首节真实编辑事件引发另一源写入后，更新、移动和删除仍提交旧正文，丢失协作者补充。基线录制成功不代表产品正确。

修复复用FileTime原锁Map，以规范有序/去重路径锁住每节源/目标，沿原执行权属核对预检实际Buffer，冲突返回既有FileWriteConflictError；Move删除源前再核对。成功字节登记同Session，释放该节锁后发布实际编辑/Watcher事件。旧公开Patch助手共用源检查；原wx新目标保护保持，不回滚或自动重放。

50个聚焦非UI正向用例180断言、核心类型、当前文档/20架构索引通过。真实Code会话17消息：独立Node协作者在真正formatter屏障内将源62→105字节；首补丁明确冲突，模型读回后以新补丁只改状态，105字节真实新增正文保留，原before/after与独立文件逐字节一致。四张本人桌面图显示中文冲突、实际差异、最终交接源及已提交首节。Review只记录成功Tool历史，没有合成错误Tool首节记录。

19条准确openai/gpt-6.1-sol请求全部streaming/200/EOF，原服务与独立协作者原进程均0，自有页/端口与临时配对auth/models退休。原业务23文件/7601行/103作品、Task23行59字节CSV、21旧完整快照/40记忆、Code/rename文件Git、72资源/46下载/三参考PDF保持；本项目六文件及两自然记忆另冻存。

配置在任务前已由bootstrap补齐终端profiles；任务首次实际Read65行正文和任务前Git配置diff保持，原formatter子树相同。Read展示归一LF而实际配置是CRLF，分别保存，禁止把展示文本冒称初始原字节。

raw-evidence.zip逐成员与scratch原件直接比字节；输入、实际项目文件、原始配置和协作者源快照只留ZIP，避免.gitattributes/行尾归一影响原证据。其他文本副本便于阅读。完整私有消息/上下文、记忆正文、数据库及凭据不入仓。

未宣称多文件事务、外部跨进程原子CAS、Linux Capsule端到端、英文/移动端/安装包。前端没有改动，没有UI自动化，真实开发/ui沿用此前正常Node Vite产物。
''',encoding='utf8',newline='\n')
print(json.dumps(json.loads((s/'archive-facts.json').read_text())))
