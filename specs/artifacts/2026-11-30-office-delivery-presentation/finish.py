from pathlib import Path
import json,socket,zipfile,shutil
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-office-delivery-presentation'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
r=read('run296-runtime.json');p=read('run296-process.json');joined=read('run296-original-handle.json');streams=read('stream-facts-run296.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==joined['exitCode']==0 and joined['sessionID']==71366 and joined['joinedChunk']=='cca6ae'and joined['tabRetired']is True
assert all(not(Path(r['root'])/'runtime/data'/name).exists()for name in ['auth.json','models.json']);port=urlparse(r['url']).port
with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
memory=read('public-facts-run296.json')['memory'];assert memory=={'revision':117,'status':'capacity_reached','pendingCount':1,'droppedPendingCount':0}
for name in ['candidate-acceptance.json','focused-validation.json','facts-run296.json','reference-facts-run296.json','protected-canonical-resource-facts.json']:assert read(name)['status']=='passed'
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
outputs=read('retained-output-files.json');native=read('retained-native-downloads.json');assert len(outputs['files'])==5 and len(native)==16
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
canonical=read('retained-canonical-resources.json');assert len(canonical)==8
for e in canonical:assert(s/'protected-canonical-resources'/e['saved']).stat().st_size==e['reference']['size']
retirement={'status':'passed_with_explicit_capacity_attention','run':{'label':'run296','originalExec':71366,'actualJoin':'cca6ae','actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'streams':streams['requests']},'modelStreams':15,'candidateMessages':53,'oldMessages':'exact all40 raw objects','oldNorthMessages':113,'protectedOldRows':7531,'protectedPrimaryFiles':23,'oldArtifacts':102,'newArtifactID':'art_g0VcOSBKI00hp7Jz0vhy','completedTasks':2,'protectedTaskRows':23,'oldCsvBytes':59,'projectDeliverables':5,'nativeDownloads':16,'protectedOfficeCanonicalResources':8,'screenshots':2,'memory':memory,'capacity':'expected durable attention with released organizer lease; pending1 retained, not claimed idle','fourPackageInputsAndOctoberIndex':'exact original bytes','initialStatusRows':177,'schemaVersion':15}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['prepare-facts.json','candidate-acceptance.json','focused-validation.json','capacity-attention-facts.json','protected-canonical-resource-facts.json','retained-canonical-resources.json','retained-output-files.json','retained-native-downloads.json','run296-author-plan.json','run296-spreadsheet-inspect.json','run296-delivery-output.json','run296-delivery-card.json','run296-delivery-resource-facts.json','run296-office-tools.json','run296-actual-guidance.json','run296-user-request.txt','run296-final-answer.md','run296-source.xlsx','run296-preview.pdf','run296-render-page-1.png','run296-native-source.xlsx','run296-native-preview.pdf','run296-original-handle.json','facts-run296.json','public-facts-run296.json','reference-facts-run296.json','stream-facts-run296.json','runtime-retirement.json','check-candidate.py','finish.py']
for stem in ['run296-record-fit-page','run296-delivery-and-capacity-notice']:names += [stem+'.jpg',stem+'.ax.txt']
manifest=[];binary={'.jpg','.png','.pdf','.xlsx'}
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if Path(name).suffix in binary:shutil.copyfile(s/name,target/name)
  else:
   content=raw.decode('utf-8-sig').replace('\r\n','\n');content='\n'.join(line.rstrip()for line in content.splitlines());(target/name).write_text(content.rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for f in manifest:assert archive.read(f['name'])==(s/f['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(f['bytes']for f in manifest),'identity':'every member compared to original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# Office交付的现成呈现语义证据

对应[Recall、根因/影响和验收](../../records/2026-11/2026-11-30-office-delivery-presentation.md)。

- [聚焦检查](focused-validation.json)：8项21正向提示断言、PPTX局部夹具结果1项4断言、后端类型、当前文档/架构检查；夹具结果不冒充原生PPTX或网页验收。
- [真实接手记录表](candidate-acceptance.json)：53自然消息/原40完整对象保持，11工具完成，真实单一交付卡提供XLSX与PDF；原表三列五行全文保留，五个原生空白填写格；实际原生读回六行/19原文文本格。XLSX5656和PDF483166字节的原生菜单下载与源完全一致。
- [实际模型投影](run296-actual-guidance.json)：13次声明及3次成功结果输入含同一共享说明，结果输入实际位于/output/0/text。没有隐藏/伪造消息、宿主去重或工具gate；单一实测结果不代表每次未来模型输出。
- [本人整页复核](run296-record-fit-page.jpg)、[最终答复及独立容量提示](run296-delivery-and-capacity-notice.jpg)为真实原生桌面交互后的截图，实际完整查看。
- [容量事实](capacity-attention-facts.json)：原记忆117版/9937令牌，capacity_reached、pending1/dropped0、整理租约已释放；正文英文是下一批界面本地化问题。未点击整理/忽略、删除输入或改写记忆，不能宣称空闲。
- [退休](runtime-retirement.json)：原exec71366/cca6ae实际0，15准确Sol完整流，成对凭据/模型目录、本人页/端口退休；7531旧行/102旧作品/主23文件/两完成Task保持，五项目成果/十六原生下载/八Office规范资源保护。

raw-evidence.zip各成员逐字节对上原scratch，清单保留实际长度；展示文本仅规范换行/空白，原始证据不改写。完整模型请求/推理、凭据/模型目录、数据库和完整旧会话不归档。UI源码未改、UI自动化未运行；Office派生预览不声称Microsoft Excel像素保真。项目记忆待整理和中文错误正文尚待后续处理，持续迭代目标继续。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(f['bytes']for f in manifest),'screenshots':2,'serviceExits':[0],'modelStreams':15,'projectDeliverables':5,'nativeDownloads':16,'memory':memory}))
