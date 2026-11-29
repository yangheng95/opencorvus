from pathlib import Path
import json,sqlite3,socket,zipfile,shutil,subprocess
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');slug='2026-11-30-pdf-inline-reading-density';target=repo/'specs/artifacts'/slug
read=lambda n:json.loads((s/n).read_text(encoding='utf8'))
joined={'run298':{'originalExec':90251,'actualJoin':'9ddcc3','actualExit':0},'run299':{'originalExec':5243,'actualJoin':'6c4127','actualExit':0},'run300':{'originalExec':78718,'actualJoin':'a23ea3','actualExit':0}}
for label,join in joined.items():
 r=read(label+'-runtime.json');p=read(label+'-process.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==0 and r['providerDrain']['allReadersSettled']and r['credentialCleanup']=='passed';assert read(label+'-tab-retired.json')['closed']
 for name in ['auth.json','models.json']:assert not(Path(r['root'])/'runtime/data'/name).exists()
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
 (s/(label+'-original-handle.json')).write_text(json.dumps(join,indent=2)+'\n')
subprocess.run(['python',str(s/'audit-streams.py'),'run298','run299','run300'],check=True)
for n in ['candidate-acceptance.json','facts-run298.json','facts-run299.json','public-facts-run299.json','reference-facts-run299.json']:assert read(n)['status']=='passed'
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
r=read('run300-runtime.json');c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for table,rows in read('original-memory-rows-private.json').items():
 for row in rows:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
validation={'status':'passed','overlayTypecheck':{'originalExec':93417,'join':'bf7486','exit':0},'cssAndPublicSurface':{'receipt':'677e60','exit':0,'references':9483,'tokens':269},'finalNodeBuild':{'originalExec':25083,'join':'2f81ef','exit':0,'seconds':55.52,'servedUI':read('candidate-acceptance.json')['servedUI']},'documents':{'receipt':'4a9f13','operations':354,'groups':26,'currentArchitecture':20},'uiAcceptance':'actual native actions and personally inspected screenshots; no UI automated tests'}
(s/'focused-validation.json').write_text(json.dumps(validation,ensure_ascii=False,indent=2)+'\n')
retirement={'status':'passed_with_unchanged_capacity_attention','runs':joined,'modelStreams':6,'businessMessages':{'Office':53,'North':113,'new':0},'protectedOldRows':7601,'oldArtifacts':103,'protectedPrimaryFiles':23,'protectedTaskRows':23,'projectDeliverables':5,'nativeDownloads':17,'protectedHistoricalNativeDownloads':16,'canonicalOfficeResources':8,'referencePDFs':2,'memoryRows':32,'memory':read('candidate-acceptance.json')['memory'],'pairedCredentialsRemoved':True,'portsRetired':True,'tabsRetired':True}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n')
visual={'status':'personally_reviewed','baselineAccepted':read('run298-joined-baseline.json')['acceptedScreens'],'candidateAccepted':[p.name for p in s.glob('run299-*.jpg')if p.name not in ['run299-initial-loading.jpg','run299-short-rotated-transition.jpg']],'excludedTransitions':['run298-short-expanded.jpg','run299-initial-loading.jpg','run299-short-rotated-transition.jpg'],'observations':['Short inline table fits all four columns and five records at 100%; large gray blank removed.','Fit page remains 100% and compact; manual125% restores full reading budget.','Expanded Fit page retains full workspace; rotated inline Fit page28% shows full page.','Portrait Fit page57% retains whole page; portrait default context shows scrollable page.','Attachment pane retains full workspace height.','Existing11pageprojectPDF internal destination1to7; pageinput9; next10; rotation and Fit page show actual content.'],'supplementalAccepted':[p.name for p in s.glob('run300-*.jpg')],'readingPosition':'Before, expanded and restored views retain the later table rows and source statement; constrained by scroll boundaries, not a pixel-position identity claim.','nativeDownload':read('run300-native-download-facts.json'),'limits':['Default portrait context screenshot is partial chat context, not whole-page proof; use portrait-fit screenshot.','Eight canonical HTTP resources and one additional actual native PDF download checked.','No new business/model task; six exact Sol streams are two preflights per runtime.']}
(s/'visual-review.json').write_text(json.dumps(visual,ensure_ascii=False,indent=2)+'\n')
names=['prepare-facts.json','candidate-acceptance.json','focused-validation.json','runtime-retirement.json','visual-review.json','facts-run298.json','facts-run299.json','public-facts-run299.json','reference-facts-run299.json','stream-facts-run298.json','stream-facts-run299.json','run298-original-handle.json','run299-original-handle.json','run299-before-ui-facts.json','run299-short-inline-fit.controls.txt','overlay-typecheck.txt','ui-build-final.txt','check-protection.py','check-public.py','check-reference.py','check-candidate.py','check-ui-runtime.py','audit-streams.py','finish.py']+[p.name for p in sorted(s.glob('run298-*.jpg'))]+[p.name for p in sorted(s.glob('run299-*.jpg'))]+[p.name for p in sorted(s.glob('run300-*.jpg'))]+['run300-original-handle.json','stream-facts-run300.json','facts-run300.json','run300-before-ui-facts.json','run300-native-download-facts.json']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith('.jpg'):shutil.copyfile(s/name,target/name)
  else:(target/name).write_text('\n'.join(line.rstrip()for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for f in manifest:assert archive.read(f['name'])==(s/f['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(f['bytes']for f in manifest),'identity':'every member compared to original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# PDF内联阅读密度证据

对应[Recall、根因与实施验收](../../records/2026-11/2026-11-30-pdf-inline-reading-density.md)。

- [基线短页](run298-short-inline-width.jpg)与[候选短页](run299-short-inline-width.jpg)：真实同一表格、四列五项原文，候选移除约350像素灰色空白，保留原比例和完整页面。
- 本人查看[整页](run299-short-inline-fit.jpg)、[手动放大](run299-short-inline-zoomed.jpg)、[展开整页](run299-short-expanded-fit.jpg)、[旋转后整页](run299-short-rotated-inline-fit.jpg)、[纵页整页](run299-portrait-fit.jpg)、[附件侧栏](run299-attachment-preview.jpg)、[项目合册](run299-project-book-first-fit.jpg)、[业务页](run299-project-book-page9.jpg)、[旋转业务页](run299-project-book-page10-rotated.jpg)。项目文件和展开保留完整工作台高度。
- [视觉记录](visual-review.json)区分七张基线、十一张主候选、四张补验和三张加载/绘制过渡帧；纵页默认截图只是部分聊天上下文，完整页以整页截图为准。内部链接1→7、输入9、下一页10为本人原生操作。补验[滚动后部](run300-reading-bottom-before-expand.jpg)、[展开](run300-reading-expanded.jpg)、[收起恢复](run300-reading-bottom-restored.jpg)仍可见末尾记录和来源；受滚动边界约束，不宣称像素位置完全相同。已原生下载一份101587字节同源PDF并逐字节核对；[下载事实](run300-native-download-facts.json)与八规范资源实际HTTP核对通过。
- [真实数据](candidate-acceptance.json)保持53/113消息完整对象、32记忆行、五成果、十六历史下载及一新增原生下载、八Office规范资源及两既有PDF原字节；7601旧行/103作品/23主文件及两Task23行/59字节CSV通过实际检查。既有容量117版/9937令牌/pending1保持，未整理或忽略。
- [验证](focused-validation.json)包括类型、CSS与公开面、文档、最终Node55.52秒构建；实际main-CShU5VoH.js2675765字节与本地构建一致。这些检查不代替视觉；未新增、修改或运行UI自动化。
- [退休](runtime-retirement.json)：原90251/9ddcc3、5243/6c4127及78718/a23ea3均退出0，六准确Sol完整流、成对凭据/模型目录、端口/专用页已退休。无新业务任务；模型流为真实Provider预检。

raw-evidence.zip逐成员对上原scratch字节；展示文本仅规范换行和尾空白。模型请求/推理、完整会话导出、记忆内容、凭据、模型目录及数据库不归档。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(f['bytes']for f in manifest),'candidateScreens':len(visual['candidateAccepted']),'baselineScreens':len(visual['baselineAccepted']),'excludedTransitions':3},ensure_ascii=False))
