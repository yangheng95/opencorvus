from pathlib import Path
import json,sqlite3,socket,zipfile,shutil,subprocess
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');slug='2026-11-30-markdown-table-density';target=repo/'specs/artifacts'/slug
read=lambda n:json.loads((s/n).read_text(encoding='utf8'))
joined={'run303':{'originalExec':27037,'actualJoin':'a12a2e','actualExit':0},'run304':{'originalExec':30114,'actualJoin':'d2f70e','actualExit':0},'run305':{'originalExec':7298,'actualJoin':'254002','actualExit':0}}
for label,join in joined.items():
 r=read(label+'-runtime.json');p=read(label+'-process.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==0 and r['providerDrain']['allReadersSettled']and r['credentialCleanup']=='passed';assert read(label+'-tab-retired.json')['closed']
 for name in ['auth.json','models.json']:assert not(Path(r['root'])/'runtime/data'/name).exists()
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
 (s/(label+'-original-handle.json')).write_text(json.dumps(join,indent=2)+'\n',encoding='utf8')
subprocess.run(['python',str(s/'audit-streams.py'),'run303','run304','run305'],check=True)
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
r=read('run305-runtime.json');c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for table,rows in read('original-memory-rows-private.json').items():
 for row in rows:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
owned=Path(read('owned-reading-file.json')['path']).resolve();north=Path(read('business-north.json')['directory']).resolve();assert owned.parent==north and owned.name=='table-density-reading-cases.md';assert owned.read_bytes()==(s/'table-density-reading-cases.md').read_bytes();size=owned.stat().st_size;owned.unlink();assert not owned.exists();(s/'owned-reading-file-retired.json').write_text(json.dumps({'status':'passed','ownedBasename':owned.name,'bytes':size,'identity':'exact original final local reading document','removedOnlyOwnedFile':True},indent=2)+'\n')
for name in ['run305-data-acceptance.json','facts-run305.json','public-facts-run305.json','reference-facts-run305.json','post-push-message-reader.json']:assert read(name)['status']=='passed'
validation={'status':'passed','overlayTypecheck':{'originalExec':29794,'actualJoin':'cd6d7b','actualExit':0},'cssAndPublicSurface':{'receipt':'3c78fd','actualExit':0,'references':9483,'tokens':269},'finalNodeBuild':{'originalExec':96905,'actualJoin':'f1134a','actualExit':0,'seconds':54.14,'servedUI':read('run305-before-ui-facts.json')['servedUI']},'documents':{'receipt':'d7941b','operations':354,'groups':26,'currentArchitecture':20},'uiTests':'none added, modified or run','nonUIContract':'unchanged; pure shared CSS presentation policy'}
(s/'focused-validation.json').write_text(json.dumps(validation,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
visual={'status':'personally_reviewed','baselineAccepted':['run303-initial.jpg','run303-wide-table-right.jpg','run303-old-top-stable.jpg'],'rejectedCandidateEvidence':['run304-wide-table-start.jpg','run304-three-column-readable.jpg'],'finalAccepted':['run305-wide-table-complete.jpg','run305-three-column-stable.jpg','run305-local-reading-top.jpg','run305-local-reading-keyboard-stable.jpg','run305-local-reading-pointer-return.jpg'],'otherFrames':{'run303-guide-initial.jpg':'actual guide lacks table; not table acceptance','run303-guide-bottom.jpg':'actual guide lacks table; not table acceptance','run303-three-column-start.jpg':'older conversation middle; not target table','run303-old-conversation-top.jpg':'virtual list paint transition; excluded','run304-three-column-start.jpg':'conversation middle; not target table','run304-three-column-stable.jpg':'only start of target table visible; use readable frame for regression','run305-three-column-restored.jpg':'conversation middle; not target table','run305-local-reading-keyboard-end.jpg':'native smooth-scroll intermediate; use subsequent stable frame'},'observations':['Final actual8column table all visible in same760px message budget, including four native identities and full excerpt column.','Default old3column table retains12ch code-label width; fourChinesecharacters record-id label restored to one line.','Local reading document clearly labeled as manual QA input, not business evidence or model output.','380px file panel shows left/right/center short-table alignment and readable Chinese prose beside long ordinary links.','Native table focus visible;12 actual Right keys reach final description column after native scroll settles; Tab leaves to next table; actual pointer horizontal gesture returns original full identifier.','Authored-right long Chinese prose grows and wraps normally;8ch is minimum, not fixed width.'],'limits':['No mobile/tablet scope.','First candidate overall screenshot1707x825 differs from baseline/final2559x1305; target message budget stays760px, no whole-window pixel comparison.','No link activation performed in this CSS-only batch; source destinations unchanged.','Six Sol streams are real credential/model preflights; no new business model task.']}
(s/'visual-review.json').write_text(json.dumps(visual,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
retirement={'status':'passed','runs':joined,'modelStreams':6,'newBusinessMessages':0,'businessMessages':{'Office':53,'North':113,'presentation':23},'protectedOldRows':7601,'oldArtifacts':103,'presentationArtifact':1,'primaryFiles':23,'taskRows':23,'projectDeliverables':5,'nativeDownloads':18,'canonicalResources':13,'referencePDFs':2,'memoryRows':30,'memory':read('run305-data-acceptance.json')['memory'],'pairedCredentialsRemoved':True,'portsRetired':True,'tabsRetired':True,'ownedReadingFileRemoved':True}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
accept=read('run305-data-acceptance.json');accept['visual']='passed final scoped reading policy; rejected global8ch retained separately';accept['visualReview']='visual-review.json';(s/'candidate-acceptance.json').write_text(json.dumps(accept,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
spec=repo/'specs/records/2026-11'/f'{slug}.md'
with spec.open('a',encoding='utf8',newline='\n')as f:f.write('''
## 最终实施、本人桌面验收与退休

最终产品仅共享markdown.css增加四行：明确right/center作者对齐列采用8ch下限，原默认/left12ch及全部其他规则保持；07-panel同步唯一策略。没有新renderer/列类型解析器、分散配置、模型消息、工具、路由、数据/版本或语言文案改动。第一全局8ch未接受，原失败图保留，不倒填通过。

本人在run305真实开发/ui复核：与基线同一约760像素宽的八列表格，四原生路径和五右对齐短列、末尾原文均可同屏查看；旧三列代码说明中“记录编号”回到原单行，正文与长代码来源可读。380像素文件预览实际通过资源管理器搜索并打开明确本地人工材料；短表left/right/center、长普通URL旁中文多字行、原生完整标识及右对齐长中文正文正常。原生聚焦长标识表，十二次Right（右方向键）后实际平滑滚动稳定在末列；紧接首次截图为动画中间态，不当最终位置；后续稳定图显示完整说明，Tab离开至下一表，指针左横滚回完整ID。未实际点击外链，不声称链接导航验收；CSS未改变目标。五张最终主证据及三张基线、两张第一候选回退证据由本人查看，其余八张过渡/非目标帧明确分类。

类型原29794/cd6d7b退出0；最终样式/公开面3c78fd（9483引用/269token）通过；最终Node原96905/f1134a退出0、54.14秒，实际main-DIsO9T78.js2675765字节对本地构建一致。文档d7941b为354操作/26组及20当前架构；这些均不代替视觉。纯CSS呈现变化无非UI契约变化，未新增/修改/运行UI自动化。旧标题片段正向数据测试未变未运行。

最终53/113/23完整消息经真实HTTP和生产MessageStore.byIDs复核一致（38ecae）；30记忆行逐对象保持，120版/9957令牌/idle/pending0/dropped0；7601旧行/103旧作品及简报实际payload/下载、23主文件、两Task23行/59字节CSV、五成果/18下载/13规范资源/两PDF通过。临时人工材料完整字节保持后仅删除本人精确创建的隔离文件，不保留新业务输入。

原27037/a12a2e、30114/d2f70e、7298/254002均退出0；六准确Sol流为每次两项真实预检，全部200/EOF，无新自然业务请求。本人三个页/成对目录/65082、59560、62718端口退休。根因不涉及调度或记忆队列，无重启旧occurrence（执行轮次）或提升旧请求额度。候选启动检查曾误沿用容量注意必带notice字段，空闲契约可省略；已改本地checker（检查器）为可选字段并重跑40c107/af5e69，产品没有错误。

[证据目录](../../artifacts/2026-11-30-markdown-table-density/README.md)保留真实图、第一候选回退、安全事实与原字节归档。raw-evidence.zip逐成员与原scratch（隔离临时目录）核对；不归档请求/推理、完整会话、记忆正文、数据库、凭据/模型目录或完整历史ZIP（压缩包）。本批不发布版本，完成范围提交/最新上游普通合并/全部待推检查及正常push（推送）后继续下一批。
''')
names=['prepare-facts.json','candidate-acceptance.json','run304-rejected-candidate.json','run305-data-acceptance.json','focused-validation.json','runtime-retirement.json','visual-review.json','owned-reading-file-retired.json','table-density-reading-cases.md','post-push-message-reader.json','run304-before-ui-facts.json','run305-before-ui-facts.json','facts-run303.json','facts-run304.json','facts-run305.json','public-facts-run305.json','reference-facts-run305.json','stream-facts-run303.json','stream-facts-run304.json','stream-facts-run305.json','run303-original-handle.json','run304-original-handle.json','run305-original-handle.json','overlay-typecheck.txt','ui-build.txt','ui-build-final.txt','check-candidate.py','check-ui-runtime.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','verify-messages.ts','finish.py']+[p.name for p in sorted(s.glob('run30[345]-*.jpg'))]
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith('.jpg'):shutil.copyfile(s/name,target/name)
  else:(target/name).write_text('\n'.join(line.rstrip()for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes']for e in manifest),'identity':'each member compared to original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# Markdown宽表阅读密度证据

对应[Recall、根因、两次方案与实际验收](../../records/2026-11/2026-11-30-markdown-table-density.md)。

- 原准确Sol的实际八列表格[基线开始](run303-initial.jpg)/[基线末列](run303-wide-table-right.jpg)，[最终同屏八列](run305-wide-table-complete.jpg)在同一760像素消息预算更紧凑；没有改写消息。默认正文保留12ch，作者right/center列8ch。
- 第一全局8ch虽让[宽表同屏](run304-wide-table-start.jpg)，却将[旧四字代码标签拆行](run304-three-column-readable.jpg)，因此拒绝；最终[旧三列表格恢复](run305-three-column-stable.jpg)与[原表](run303-old-top-stable.jpg)的标签/正文/来源仍可读。[视觉记录](visual-review.json)区分三基线、两第一候选证据、五最终主证据及八其他帧，不把过渡画面当最终状态。
- [本地人工阅读文档](table-density-reading-cases.md)明确不是业务资料或模型输出。实际资源管理器搜索后打开380像素文件预览，[短表对齐/长链接旁正文](run305-local-reading-top.jpg)、[原生键盘到末列](run305-local-reading-keyboard-stable.jpg)、[Tab离开和指针返回](run305-local-reading-pointer-return.jpg)均本人查看；长右对齐中文正文按内容正常增长/换行。临时文件[已精确退休](owned-reading-file-retired.json)，未向模型发送或加入业务消息。
- [验证](focused-validation.json)：类型、样式与公开面、文档及54.14秒Node构建通过；实际main-DIsO9T78.js2675765字节一致。纯CSS无非UI契约变化，未新增/修改/运行UI自动化。没有点击外链，不宣称链接导航验收。
- [数据核对](candidate-acceptance.json)及[生产消息读取器](post-push-message-reader.json)确认53/113/23完整对象、30记忆行/120版idle/pending0、五成果/18下载/13规范资源/两参考PDF；7601旧行、103旧作品和简报实际payload/下载、23主文件/两Task23行59字节CSV通过。
- [退休](runtime-retirement.json)：三个原exec均退出0，六准确Sol完整预检流200/EOF，无新业务任务；成对凭据/模型目录、端口、本人页退休。第一候选数据检查通过不能替代其失败的视觉验收。

raw-evidence.zip逐成员对原scratch字节；展示文本只规范换行和尾空白。完整请求/推理/消息/记忆/数据库/凭据/模型目录及完整历史ZIP不归档。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes']for e in manifest),'screens':len(list(s.glob('run30[345]-*.jpg'))),'finalAccepted':5},ensure_ascii=False))
