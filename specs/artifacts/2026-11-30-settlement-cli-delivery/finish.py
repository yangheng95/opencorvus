from pathlib import Path
import json,sqlite3,socket,zipfile
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-settlement-cli-delivery'
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
def save(name,value):(s/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
save('run314-original-handle.json',{'originalExec':25510,'chunk':'dffc21','actualExit':0})
joined={label:read(label+'-original-handle.json')for label in ['run313','run314']}
for label,join in joined.items():
 r=read(label+'-runtime.json');assert r['state']=='exited' and r['exitCode']==join['actualExit']==0 and r['credentialCleanup']=='passed' and r['providerDrain']['allReadersSettled'];assert read(label+'-tab-retired.json')['closed']
 for name in ['auth.json','models.json']:assert not (Path(r['root'])/'runtime/data'/name).exists()
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert (repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert (Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
out=read('baseline-owned-output.json')
for f in out['files']:assert (Path(out['directory'])/f['name']).read_bytes()==(s/'baseline-owned-output'/f['name']).read_bytes()
north=Path(read('business-north.json')['directory'])
for p in (s/'preserved-code').iterdir():assert p.read_bytes()==(north/'reconciliation_tool'/p.name).read_bytes()
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
for f in read('accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
roots=list((north/'.opencorvus/.r/project/attachments').glob('*'));assert len(roots)==1
for f in read('accepted-canonical-resources-final.json'):assert (roots[0]/f['saved']).read_bytes()==(s/'protected-canonical-resources'/f['saved']).read_bytes()
c=sqlite3.connect((Path(read('run314-runtime.json')['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run314-current-memory-rows-private.json','original-project-rows.json','original-task-rows.json']:
 for table,rows in read(name).items():
  for row in rows:
   key='id'if'id'in row else'task_id';assert dict(c.execute('SELECT * FROM '+table+' WHERE '+key+'=?',(row[key],)).fetchone())==row
for name in ['run314-final-facts.json','facts-run314.json','public-facts-run314.json','reference-facts-run314.json']:assert read(name)['status']=='passed'
validation=read('focused-validation.json');validation['status']='passed_real_desktop_and_actual_program_delivery';validation['rendererSurface']={'receipt':'2c156a','exitCode':0};validation['UI']='Native desktop screenshots personally reviewed; actual two menu downloads exact source bytes. Pure CSS change; no UI automation or new non-UI implementation tests.';save('focused-validation.json',validation)
visual={'status':'personally_reviewed','baseline':['run313-task-start-stable.jpg','run313-short-json-fixed-height-baseline.jpg'],'candidate':['run314-natural-text-cards-stable.jpg','run314-json-find-value.jpg','run314-report-last-line.jpg','run314-report-expanded-stable.jpg','run314-report-expanded-start.jpg','run314-json-expanded.jpg','run314-inline-restored-final.jpg'],'observations':['Short original JSON uses three wrapped display lines plus original trailing LF, removing inherited220px blank area. Chinese types and all decimal strings remain readable.','Same37-line Markdown uses bounded inner reader, native Go to line37 shows complete original boundary and actual error. Expanded report shows readable first and last lines.','Native Find locates original refund value; expanding each File and closing restores natural inline cards. Actual download menus save253/2359 original bytes.'],'excludedPrivateFrames':{'run314-natural-text-card-initial.jpg':'initial scroll framing, not final acceptance','run314-report-expanded.jpg':'popover transition still inline'},'limits':['Desktop Chinese controls only in this CSS batch; no new language strings.','No new PDF/Code entry screenshots this batch: File selector direct child is text only, other existing declarations unchanged. Prior PDF case batch remains separate evidence.','Read-only Markdown source reader is not a rendered Markdown page.','Expected status program exit2 is correct error contract, not scheduling failure.','One AX outer-scroll target was covered; fresh screenshot showed the full short card already framed, no product patch from that input failure.']};save('visual-review.json',visual)
retirement={'status':'passed','runs':joined,'streams':26,'streamCounts':[24,2],'model':'gpt-6.1-sol','allStreaming':True,'readers':'settled EOF','pairedCredentialAndCatalogueCleanup':True,'portsRetired':[62951,54920],'tabsRetired':True,'memoryRows':30,'memory':read('run314-final-facts.json')['memory'],'coverage':130,'oldMessages':[53,113,46,34,4],'newCompleteMessages':22,'oldRows':7601,'oldArtifacts':103,'nativeDownloads':24,'canonicalResources':27,'referencePDFs':3,'newOwnedFiles':8};save('runtime-retirement.json',retirement)
names=['prepare-facts.json','request-baseline.txt','run313-baseline-facts.json','run313-deliveries.json','run314-before-ui-facts.json','run314-final-facts.json','run314-new-native-downloads.json','focused-validation.json','visual-review.json','runtime-retirement.json','facts-run314.json','public-facts-run314.json','reference-facts-run314.json','overlay-build.txt','check-baseline.py','check-candidate.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','finish.py']
for label in joined:names+=['stream-facts-'+label+'.json',label+'-original-handle.json',label+'-tab-retired.json']
names+=visual['baseline']+visual['candidate'];names+=['baseline-owned-output/'+f['name']for f in read('baseline-owned-output.json')['files']]
assert len(names)==len(set(names));manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)});dest=target/name;dest.parent.mkdir(parents=True,exist_ok=True)
  if name.startswith('baseline-owned-output/')or Path(name).suffix in ['.jpg','.png','.pdf']:dest.write_bytes(raw)
  else:dest.write_text('\n'.join(x.rstrip()for x in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(x['bytes']for x in manifest),'identity':'each member compared directly with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# 文本文件交付卡阅读高度证据

对应[Recall、根因和实施结果](../../records/2026-11/2026-11-30-settlement-cli-delivery.md)。

- [真实基线](run313-short-json-fixed-height-baseline.jpg)：仅三行软换行的253字节JSON继承220px最低高度，37行说明初始仅显示约九行。根因是现自然高度样式遗漏File的ResourceTextPreview消费者；四处选择器复用同一声明，不新增尺寸算法或状态。
- [稳定候选](run314-natural-text-cards-stable.jpg)、[查找原值](run314-json-find-value.jpg)、[跳到末行](run314-report-last-line.jpg)、[展开末段](run314-report-expanded-stable.jpg)/[首段](run314-report-expanded-start.jpg)、[JSON展开](run314-json-expanded.jpg)及[关闭还原](run314-inline-restored-final.jpg)均实际桌面交互、本人看图。[视觉记录](visual-review.json)明确过渡帧与关联入口未新增复核的范围，不以自动化或静态检查替代。
- [真实程序与原始输出](run313-baseline-facts.json)、[最终checker](run314-final-facts.json)证明review实际退出0、6/17.65、原组序3/23.65、2/-6.00、1/0.00；status实际退出2、INVALID_AMOUNT/金额/物理第8行。保存与下载JSON逐字节等于原stdout，说明2359字节；八个[原始成果](baseline-owned-output/复核说明.md)保留原字节，空流保留空文件。候选复用同一自然消息和原作品，没有让模型重写成果掩盖布局。
- [检查](focused-validation.json)：正常Node构建58.41秒、CSS变量、渲染公开接口、文档354/26、架构20；只有样式改动，没有UI自动化或镜像实现测试。[退休](runtime-retirement.json)：26准确Sol流全部200/EOF、两个原exec实际退出0，成对凭据/模型目录、端口和本人页退休。
- [数据保护](run314-final-facts.json)：五旧会话完整53/113/46/34/4消息、四Office作品、旧7601行/103作品、23主文件、两Completed Task23行、九输入/三代码/五旧成果、22旧下载保持；新增两下载后24、两规范源后27。125版/9809令牌/idle/待处理0/丢弃0，候选30记忆行精确不变，覆盖130由真实输入自然产生。

raw-evidence.zip每个成员直接与原scratch字节比较。展示日志只规范换行与尾空白，八个原始成果不转换。完整请求、推理、消息、记忆、数据库、凭据/模型目录、历史ZIP和私有配置不归档。未修改业务脚本/输入/依赖/持久格式或发布版本。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(x['bytes']for x in manifest),'desktopScreens':len(visual['baseline']+visual['candidate'])}))
