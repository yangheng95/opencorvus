from pathlib import Path
import json,socket,zipfile,shutil
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-handoff-office-checklist'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run294',20740,'ab1d4f'),('run295',13151,'332914')]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');joined=read(label+'-original-handle.json');st=read('stream-facts-'+label+'.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==joined['exitCode']==0 and joined['sessionID']==handle and joined['joinedChunk']==chunk and joined['tabRetired']is True
 assert all(not(Path(r['root'])/'runtime/data'/name).exists()for name in ['auth.json','models.json']);port=urlparse(r['url']).port
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoin':chunk,'actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'streams':st['requests']})
assert read('public-facts-run295.json')['memory']=={'revision':117,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for name in ['candidate-content-acceptance.json','candidate-native-downloads.json','focused-validation.json','facts-run295.json','reference-facts-run295.json']:assert read(name)['status']=='passed'
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
outputs=read('retained-output-files.json');native=read('retained-native-downloads.json')
assert len(outputs['files'])==5 and len(native)==14
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
tools=read('run295-scoped-tools.json');pub=next(p for p in tools if p['tool']=='publish_interactive_artifact');new_ids=['art_g0VcOEVv500CrFmn6YbV','art_g0VcOGWk500iChJi4DFT','art_g0VcONOdf000XaNPrBmx',pub['state']['metadata']['artifactID']]
retirement={'status':'passed','runs':runs,'modelStreams':44,'newConversationBaselineMessages':22,'candidateMessages':40,'oldCandidateMessages':'exact all22 raw message objects','oldNorthMessages':113,'protectedOldRows':7309,'protectedPrimaryFiles':23,'oldArtifacts':98,'newArtifacts':new_ids,'completedTasks':2,'protectedTaskRows':23,'oldCsvBytes':59,'projectDeliverables':5,'nativeDownloads':14,'screenshots':12,'excludedReadingStateCapture':'run294-review-reading-before.jpg targets background57%, not target popup; first view-reset root unproved','memory':read('public-facts-run295.json')['memory'],'fourPackageInputsAndOctoberIndex':'exact original bytes','initialStatusRows':177,'schemaVersion':15}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['prepare-facts.json','baseline-acceptance.json','candidate-content-acceptance.json','candidate-native-downloads.json','focused-validation.json','runtime-retirement.json','retained-output-files.json','retained-native-downloads.json','native-runtime-restoration.json','native-inspection-receipts.json','native-table-help.json','native-table-get.json','native-section-get.json','run294-original-author-plan.json','run295-author-plan.json','run295-actual-width-schema.json','run295-old-source-inspect.json','run294-office-tools.json','run295-office-tools.json','run294-delivery-output.json','run295-delivery-output.json','run294-delivery-resource-facts.json','run295-delivery-resource-facts.json','run295-preserved-first-artifact.json','run295-preserved-review-artifact.json','run294-user-request.txt','run294-reading-review-request.txt','run295-user-request.txt','run294-final-answer.md','run295-final-answer.md','run294-source.docx','run294-preview.pdf','run294-render-page-1.png','run295-source.docx','run295-preview.pdf','run295-render-page-1.png','run294-native-docx.docx','run294-native-pdf.pdf','run295-native-source.docx','run295-native-preview.pdf','check-candidate.py','native-inspect.ts','finish.py']
for label in ['run294','run295']:names += [label+'-original-handle.json','facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
stems=['run294-office-inline','run294-office-fit-page','run294-office-view-reset-observation','run294-review-reading-before','run294-review-reading-owned','run294-review-width-top','run294-review-width-bottom','run294-source-download-dialog','run295-wide-inline','run295-wide-fit-page','run295-wide-width-top','run295-wide-width-bottom']
for stem in stems:
 names.append(stem+'.jpg')
 if(s/(stem+'.ax.txt')).exists():names.append(stem+'.ax.txt')
manifest=[];binary={'.jpg','.png','.pdf','.docx','.webp'}
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if Path(name).suffix in binary:shutil.copyfile(s/name,target/name)
  else:
   content=raw.decode('utf-8-sig').replace('\r\n','\n');content='\n'.join(line.rstrip()for line in content.splitlines());(target/name).write_text(content.rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for f in manifest:assert archive.read(f['name'])==(s/f['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(f['bytes']for f in manifest),'identity':'every member compared to original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# 中文接手清单 Office 列宽交付证据

对应[根因、影响、Recall与验收记录](../../records/2026-11/2026-11-30-handoff-office-checklist.md)。

- [聚焦检查](focused-validation.json)：27项46正向断言、真实受管Office文档生命周期1项75断言、后端类型、文档和架构索引；未选XLSX明确跳过。
- [候选内容](candidate-content-acceptance.json)和[原生下载](candidate-native-downloads.json)：完整原文计划仅改文件名/列网格，真实读回1800/4904/1600；DOCX7221和PDF101587字节，原件下载完全一致，旧源和22完整消息保持。
- [整页](run295-wide-fit-page.jpg)、[放大表头](run295-wide-width-top.jpg)、[末行与来源](run295-wide-width-bottom.jpg)由本人原生桌面交互后实际查看。十二截图中run294-review-reading-before是误操作背景阅读器，明确排除其目标状态证明；没有据此修改界面代码。
- [服务退休](runtime-retirement.json)：两原exec句柄退出0、44准确Sol完整流、成对凭据/模型目录和端口/本人页退休、记忆117空闲、7309旧行/98旧作品/原文件/两已完成Task保持。
- [原生工具恢复](native-runtime-restoration.json)：裸帮助调用遗漏受管环境导致临时副本自动更新，真实包身份检查拦截；恢复锁定1.0.158原字节后，经受管入口重跑原检查全部通过。意外二进制副本仅私有保存。

raw-evidence.zip每个成员逐字节核对原scratch文件，清单记录真实原始长度；旁边文本只规范展示换行/空白，不替代原始证据。完整模型请求/推理、凭据和完整模型目录、数据库、完整历史会话导出及临时二进制排除。UI源码未改、未运行UI自动化。Office预览沿现有原生HTML/Paged.js，不宣称Microsoft Word像素保真或移动端验收。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(f['bytes']for f in manifest),'screenshots':12,'serviceExits':[0,0],'modelStreams':44,'projectDeliverables':5,'nativeDownloads':14}))
