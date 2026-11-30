from pathlib import Path
import json,sqlite3,socket,zipfile
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-settlement-table-review'
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def save(n,x):(s/n).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
joined={label:read(label+'-original-handle.json')for label in ['run315','run316','run317']}
for label,join in joined.items():
 r=read(label+'-runtime.json');assert r['state']=='exited'and r['exitCode']==join['actualExit']==0 and r['credentialCleanup']=='passed'and r['providerDrain']['allReadersSettled'];assert read(label+'-tab-retired.json')['closed']
 for name in ['auth.json','models.json']:assert not(Path(r['root'])/'runtime/data'/name).exists()
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert(Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
north=Path(read('business-north.json')['directory'])
for p in(s/'preserved-code').iterdir():assert p.read_bytes()==(north/'reconciliation_tool'/p.name).read_bytes()
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
for f in read('accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
roots=list((north/'.opencorvus/.r/project/attachments').glob('*'));assert len(roots)==1
for f in read('accepted-canonical-resources-final.json'):assert(roots[0]/f['saved']).read_bytes()==(s/'protected-canonical-resources'/f['saved']).read_bytes()
c=sqlite3.connect((Path(read('run317-runtime.json')['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run317-current-memory-rows-private.json','original-project-rows.json','original-task-rows.json']:
 for table,rows in read(name).items():
  for row in rows:
   key='id'if'id'in row else'task_id';assert dict(c.execute('SELECT * FROM '+table+' WHERE '+key+'=?',(row[key],)).fetchone())==row
for name in ['run317-final-facts.json','facts-run317.json','public-facts-run317.json','reference-facts-run317.json']:assert read(name)['status']=='passed'
validation={'status':'passed','change':'shared non-UI model-facing Table CSV scope and text-escaping contract','focusedPositiveTest':{'file':'test/prompt/interactive-artifact-guidance.test.ts','pattern':'projects native Table CSV download semantics','originalExec':83012,'actualJoin':'2dd08c','actualExit':0,'tests':1,'assertions':4,'runnerSeconds':9.64,'rawLog':'not separately captured; original tool receipt is the execution evidence'},'coverage':['PublishInteractiveArtifactTool.init description','createPublishInteractiveArtifactAiTool description','PrimaryAssistantRegistry Chat prompt','WORK_RUNTIME_PROMPT'],'docs':{'receipt':'616241','operations':354,'groups':26,'architectureDocuments':20},'actualRequest':'candidate-request-projection.json contains exact shared-fragment probe locations in real streaming model instructions and public tool description','realDownloads':'150-byte exact original and335-byte generated full6-row/5-column published-order table; negative text prefixes explicitly verified','frontend':'No frontend code or asset change; existing built desktop UI reviewed. No UI automated tests.'};save('focused-validation.json',validation)
visual={'status':'personally_reviewed','baseline':['run315-task-start.jpg','run315-table-original-order.jpg','run315-amount-ascending.jpg','run315-amount-descending.jpg','run315-filtered-download-contract-stable.jpg','run315-source-download-preview.jpg','run315-expanded-filtered-table.jpg'],'candidate':['run316-corrected-download-answer.jpg','run316-cleared-six-rows.jpg','run317-exact-csv-contract-answer.jpg'],'observations':['Full6 rows and separate exact amount text/numeric sort columns reviewed; actual ascending and descending identities match original decimals.','Combination refund N02 shows1/6; expanded view retains query and sort, clearing restores6/6. During filter, card CSV actually downloads all6 in published order while canonical source download remains150 original bytes.','316 natural answer correctly distinguishes generated5-column table from3-column original and visible1row; it is intermediate evidence because string escaping still needed explicit guidance.','317 complete natural answer explains exact negative text prefixes for both refunds, numeric representations and unchanged original source. Baseline6 and intermediate8 complete messages preserved.','Memory capacity attention was visibly localized; no manual organize, ignore, clear or acknowledge action was used.'],'excludedPrivateFrames':{'run315-task-composer.jpg':'initial home transition before text repaint','run315-current-native-state.jpg':'own stale-index example confirmation, preserved original draft and no delegation','run315-filtered-download-contract.jpg':'intermediate Chinese input before full combined query'},'limits':['Desktop Chinese controls and natural answers only; no new UI implementation or locales.','No Office-client fidelity claim; generated CSV text differs intentionally from immutable source bytes.','Memory capacity is an existing explicit boundary; final facts separately report retained pending occurrences and coverage, not a false idle settlement.']};save('visual-review.json',visual)
for source,dest in [('run315-frozen-messages-private.json','baseline-visible-answer.txt'),('run316-messages-private.json','intermediate-visible-answer.txt')]:
 messages=read(source);text='\n'.join(p['text']for p in messages[-1]['parts']if p['type']=='text');(s/dest).write_text(text+'\n',encoding='utf8')
final=read('run317-final-facts.json');retirement={'status':'passed','runs':joined,'streamCounts':[read('stream-facts-'+label+'.json')['requests']for label in joined],'readers':'all settled EOF','pairedCredentialAndCatalogueCleanup':True,'portsRetired':[51138,61748,64425],'tabsRetired':True,'oldFullMessages':[53,113,46,34,4,22],'tableMessages':10,'oldRows':7601,'oldArtifacts':103,'retainedOutputs':13,'nativeDownloads':final['nativeDownloads'],'canonicalResources':final['canonicalResources'],'referencePDFs':3,'memoryRows':final['memoryRows'],'memory':final['memory'],'coverage':final['coverage'],'pendingOccurrenceIDs':final['pendingOccurrenceIDs'],'noManualMemoryMutation':True};save('runtime-retirement.json',retirement)
names=['prepare-facts.json','request-baseline.txt','request-candidate.txt','request-escaping.txt','baseline-visible-answer.txt','intermediate-visible-answer.txt','candidate-visible-answer.txt','run315-download-facts.json','run317-final-facts.json','candidate-request-projection.json','focused-validation.json','visual-review.json','runtime-retirement.json','facts-run317.json','public-facts-run317.json','reference-facts-run317.json','check-final.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','finish.py']
for label in joined:names+=['stream-facts-'+label+'.json',label+'-original-handle.json',label+'-tab-retired.json']
names+=visual['baseline']+visual['candidate']
for f in read('run315-download-facts.json')['files']:
 name='native-downloads/'+f['filename'];p=s/name;p.parent.mkdir(exist_ok=True);p.write_bytes((s/'protected-native-downloads'/f['filename']).read_bytes());names.append(name)
assert len(names)==len(set(names));manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)});dest=target/name;dest.parent.mkdir(parents=True,exist_ok=True)
  if name.startswith('native-downloads/')or Path(name).suffix in ['.jpg','.png','.pdf']:dest.write_bytes(raw)
  else:dest.write_text('\n'.join(x.rstrip()for x in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'native-downloads/.gitattributes').write_text('* -text whitespace=cr-at-eol\n',encoding='utf8',newline='\n')
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(x['bytes']for x in manifest),'identity':'each member compared directly with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# 结算交互表格下载合同证据

对应[Recall、根因和完整结果](../../records/2026-11/2026-11-30-settlement-table-review.md)。

- [真实原表](run315-table-original-order.jpg)、[金额升序](run315-amount-ascending.jpg)/[降序](run315-amount-descending.jpg)、[组合搜索1/6](run315-filtered-download-contract-stable.jpg)、[展开保留](run315-expanded-filtered-table.jpg)、[源原件下载](run315-source-download-preview.jpg)均本人原生交互/看图；金额原文与数值排序列分别保留真实含义。
- 初次自然回答[不能确认表卡导出](baseline-visible-answer.txt)，但实际下载已证明固定合同：[下载事实](run315-download-facts.json)，表卡335字节/5列/全6笔发布原序，源原件150字节/3列逐字节相同。负金额字符串有现有文本保护单引号，数值列没有；生成CSV不能当源原件。
- 唯一共享说明同时进入两个公开工具定义和Chat/Work提示。[316范围解释](run316-corrected-download-answer.jpg)是中间结果；[317完整文本表示](run317-exact-csv-contract-answer.jpg)/[实际自然回答](candidate-visible-answer.txt)逐笔解释两退款、尾随零、数值列及原件身份。[真实请求投影](candidate-request-projection.json)证明完整片段同时位于实际流式请求instructions与工具description。
- [聚焦正向检查](focused-validation.json)1测试/4断言通过；文档354/26、架构20。后端提示词修改，不重建无变化的前端，不运行UI自动化。[最终checker](run317-final-facts.json)核对原六/中间八消息精确前缀、同一作品、六旧会话53/113/46/34/4/22完整消息、全部旧保护资源/成果和实际下载。
- [视觉记录](visual-review.json)列10张本人桌面图、过渡帧和能力边界；[正常退休](runtime-retirement.json)列三个原exec退出、精确Sol流EOF和配对目录/端口/页面退休。记忆状态、自然覆盖及容量待处理按真实事实列出；无手工清空/确认或假称idle。

raw-evidence.zip逐成员与原scratch字节比较；两个native-downloads原CSV保持原字节并使用局部Git属性。完整私有请求、推理、消息、记忆、数据库、凭据/模型目录、历史ZIP和私有配置不归档。未修改原数据/脚本/导出器/表格状态/依赖或版本。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(x['bytes']for x in manifest),'desktopScreens':len(visual['baseline']+visual['candidate'])}))
