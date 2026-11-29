from pathlib import Path
import json,socket,zipfile,shutil,sqlite3
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-project-memory-notice-localization'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
r=read('run297-runtime.json');p=read('run297-process.json');joined=read('run297-original-handle.json');streams=read('stream-facts-run297.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==joined['exitCode']==0 and joined['sessionID']==76342 and joined['joinedChunk']=='ce7b7b'and joined['tabRetired']is True
assert all(not(Path(r['root'])/'runtime/data'/name).exists()for name in ['auth.json','models.json']);port=urlparse(r['url']).port
with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for table,rows in read('original-memory-rows-private.json').items():
 for row in rows:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
memory=read('public-facts-run297.json')['memory'];assert memory=={'revision':117,'status':'capacity_reached','pendingCount':1,'droppedPendingCount':0}
for name in ['candidate-acceptance.json','focused-validation.json','facts-run297.json','reference-facts-run297.json','run297-before-ui-facts.json']:assert read(name)['status']=='passed'
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
outputs=read('retained-output-files.json');native=read('protected-native-downloads.json');canonical=read('protected-canonical-resources.json');assert len(outputs['files'])==5 and len(native)==16 and len(canonical)==8
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
retirement={'status':'passed_with_unchanged_capacity_attention','run':{'label':'run297','originalExec':76342,'actualJoin':'ce7b7b','actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'streams':streams['requests']},'modelStreams':2,'oldOfficeMessages':53,'oldNorthMessages':113,'messageIdentity':'all original raw objects exact; no new business request','protectedOldRows':7601,'protectedPrimaryFiles':23,'oldArtifacts':103,'newArtifacts':0,'protectedMemoryRows':{'memory_file':13,'memory_chunk':19},'completedTasks':2,'protectedTaskRows':23,'oldCsvBytes':59,'projectDeliverables':5,'nativeDownloads':16,'canonicalOfficeResources':8,'candidateAcceptedScreenshots':5,'preservedTransitionScreenshots':1,'baselineScreenshots':1,'memory':memory,'capacity':'existing durable attention and pending1 unchanged; no organize/acknowledge invoked','localeRestored':'zh-CN','fourPackageInputsAndOctoberIndex':'exact original bytes','initialStatusRows':177,'schemaVersion':15};(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['prepare-facts.json','candidate-acceptance.json','focused-validation.json','capacity-attention-facts.json','protected-canonical-resources.json','retained-output-files.json','protected-native-downloads.json','run297-before-ui-facts.json','run297-original-handle.json','facts-run297.json','public-facts-run297.json','reference-facts-run297.json','stream-facts-run297.json','runtime-retirement.json','check-candidate.py','check-ui-runtime.py','finish.py']
for stem in ['run296-delivery-and-capacity-notice','run297-notice-zh-closed','run297-notice-zh-details','run297-notice-en-closed','run297-notice-en-details-transition','run297-notice-en-details','run297-notice-zh-restored']:names += [stem+'.jpg',stem+'.ax.txt']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith('.jpg'):shutil.copyfile(s/name,target/name)
  else:
   content=raw.decode('utf-8-sig').replace('\r\n','\n');content='\n'.join(line.rstrip()for line in content.splitlines());(target/name).write_text(content.rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for f in manifest:assert archive.read(f['name'])==(s/f['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(f['bytes']for f in manifest),'identity':'every member compared to original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# 项目记忆提示本地化证据

对应[Recall、根因/影响与验收](../../records/2026-11/2026-11-30-project-memory-notice-localization.md)。

- [实际基线](run296-delivery-and-capacity-notice.jpg)为中文页面显示英文产品正文，原持久注意状态真实保留。
- 本人实际查看候选[中文摘要](run297-notice-zh-closed.jpg)、[中文详情](run297-notice-zh-details.jpg)、[英文摘要和语言选择](run297-notice-en-closed.jpg)、[稳定英文详情](run297-notice-en-details.jpg)、[恢复中文](run297-notice-zh-restored.jpg)。两种语言的标题/摘要/详情控件和动作正确，原技术诊断完整、可展开/收起、无重叠或裁切。英文详情transition截图是旧绘制帧，明确排除展开视觉证明，保留原件。
- [真实数据验收](candidate-acceptance.json)：原53/113完整自然消息、7601旧行/103作品/23主文件、三项目32记忆行不变；五成果/十六原生下载/八Office规范资源原字节保持。notice原文/代次/确认状态、117版/9937令牌/pending1/dropped0/capacity_reached保持，无新业务消息/作品、未整理或忽略。
- [检查与构建](focused-validation.json)：类型、双语目录3474键、样式/公开面、文档和Node真实构建通过；main-CRgObpC5.js2675765字节与实际服务资源完全一致。这些静态检查不代替本人视觉，未新增/修改/运行UI自动化。
- [服务退休](runtime-retirement.json)：原76342/ce7b7b退出0、2准确Sol完整流、成对凭据/模型目录和本人页/端口退休；语言恢复zh-CN。

raw-evidence.zip每个成员逐字节对上原scratch，清单记录真实长度；展示文本仅规范换行/空白。完整记忆内容、模型请求/推理、凭据和模型目录、数据库不归档。七态完成类型/目录映射，本次实际视觉只覆盖真实容量状态两种语言；不宣称其他六态都实际呈现，也不宣称容量整理完成。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(f['bytes']for f in manifest),'acceptedCandidateScreenshots':5,'baseline':1,'excludedTransition':1,'serviceExit':0,'modelStreams':2,'memory':memory}))
