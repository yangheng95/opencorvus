from pathlib import Path
import json,sqlite3,socket,zipfile
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');slug='2026-11-30-pdf-match-case';target=repo/'specs/artifacts'/slug
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
def save(name,value):(s/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
joined={label:read(label+'-original-handle.json')for label in ['run311','run312']}
for label,join in joined.items():
 r=read(label+'-runtime.json');assert r['state']=='exited' and r['exitCode']==join['actualExit']==0 and r['credentialCleanup']=='passed' and r['providerDrain']['allReadersSettled'];assert read(label+'-tab-retired.json')['closed']
 for name in ['auth.json','models.json']:assert not (Path(r['root'])/'runtime/data'/name).exists()
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert (repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert (Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
north=Path(read('business-north.json')['directory'])
for p in (s/'preserved-code').iterdir():assert p.read_bytes()==(north/'reconciliation_tool'/p.name).read_bytes()
for f in read('protected-reference-pdfs-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
for f in read('accepted-native-downloads.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
roots=list((north/'.opencorvus/.r/project/attachments').glob('*'));assert len(roots)==1
for f in read('accepted-canonical-resources.json'):assert (roots[0]/f['saved']).read_bytes()==(s/'protected-canonical-resources'/f['saved']).read_bytes()
c=sqlite3.connect((Path(read('run312-runtime.json')['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run312-current-memory-rows-private.json','original-project-rows.json','original-task-rows.json']:
 for table,rows in read(name).items():
  for row in rows:
   key='id'if'id'in row else'task_id';assert dict(c.execute('SELECT * FROM '+table+' WHERE '+key+'=?',(row[key],)).fetchone())==row
for name in ['run311-baseline-facts.json','run312-final-facts.json','facts-run312.json','public-facts-run312.json','reference-facts-run312.json']:assert read(name)['status']=='passed'
validation=read('focused-validation.json');validation['status']='passed_real_desktop_three_entry_review';validation['realTask']={'model':'openai/gpt-6.1-sol','messages':4,'completedTools':['glob','read'],'inputBytes':3710,'literalCaseCounts':[2,2,2]};save('focused-validation.json',validation)
visual={'status':'personally_reviewed','baseline':['run311-task-start-stable.jpg','run311-source-initial.jpg','run311-case-insensitive-six-matches.jpg'],'candidate':['run312-default-six-matches.jpg','run312-upper-case-two-matches.jpg','run312-upper-case-page2.jpg','run312-lower-case-two-matches.jpg','run312-mixed-case-two-matches.jpg','run312-keyboard-restored-six.jpg','run312-reopen-retains-option.jpg','run312-english-case-sidebar.jpg','run312-english-enter-wrapped.jpg','run312-independent-attachment-sidebar.jpg','run312-independent-exact-highlights.jpg','run312-source-switch-resets-option-stable.jpg','run312-artifact-expanded-case-keyboard.jpg','run312-artifact-expanded-case-label-stable.jpg'],'excludedPrivateFrames':{'run311-task-start.jpg':'composer transition','run312-source-switch-resets-option.jpg':'find bar before repaint','run312-artifact-expanded-case.jpg':'inline after initial mouse action, not expanded acceptance','run312-artifact-expanded-before-keyboard.jpg':'supplemental unselected view','run312-artifact-expanded-case-label-click.jpg':'query recalculation pending'},'observations':['Default INPUT_ERROR six matches; each exact-case spelling yields two corresponding literal highlights in sidebar and attachment.','Next match and Enter cross pages; English wrapped count and complete narrow sidebar controls personally viewed. Space returns to six results.','Same document close/reopen retains selection with cleared query. PDF to original CSV to PDF resets file reader to first page, blank query, default case option; separate attachment state retained.','Two real readers show independent lower/upper queries and corresponding highlights.','Existing artifact expanded preview N01 has one actual match; native keyboard and visible-label mouse toggles work. This artifact does not contain three case variants, so its single result is not claimed as six-to-two semantic proof.'],'limits':['Desktop only; no UI automated test or Microsoft PDF client fidelity claim.','Two initial mouse attempts dismissed the expanded surface; exact input-geometry cause unproven. Visible label and keyboard subsequently passed without product patch.','Actual source input retained as third protected manual reference, not business facts.']};save('visual-review.json',visual)
retirement={'status':'passed','runs':joined,'streams':8,'streamCounts':[6,2],'model':'gpt-6.1-sol','allStreaming':True,'readers':'settled EOF','pairedCredentialAndCatalogueCleanup':True,'portsRetired':[52493,55112],'tabsRetired':True,'initialLocaleRestored':'zh-CN','memoryRows':30,'memory':read('run312-final-facts.json')['memory'],'coverage':'129, all30 candidate memory rows unchanged','oldMessages':[53,113,46,34],'newCompleteMessages':4,'oldRows':7601,'oldArtifacts':103,'oldNativeDownloads':22,'canonicalResources':25,'referencePDFs':3,'retainedManualInputBytes':3710};save('runtime-retirement.json',retirement)
names=['prepare-facts.json','create-reading-input.py','reading-input.json','case-sensitive-handoff-review.pdf','input-page-1.png','input-page-2.png','request-baseline.txt','run311-baseline-facts.json','run312-before-ui-facts.json','run312-final-facts.json','focused-validation.json','visual-review.json','runtime-retirement.json','facts-run312.json','public-facts-run312.json','reference-facts-run312.json','overlay-build.txt','overlay-typecheck.txt','overlay-typecheck-initial-path-error.txt','check-baseline.py','check-final.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','finish.py']
for label in joined:names += ['stream-facts-'+label+'.json',label+'-original-handle.json',label+'-tab-retired.json']
names+=visual['baseline']+visual['candidate'];assert len(names)==len(set(names));manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if Path(name).suffix in ['.jpg','.png','.pdf']:(target/name).write_bytes(raw)
  else:(target/name).write_text('\n'.join(x.rstrip()for x in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(x['bytes']for x in manifest),'identity':'each member compared directly with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# PDF查找大小写选项证据

对应[Recall、根因和实施结果](../../records/2026-11/2026-11-30-pdf-match-case.md)。

- [校对原PDF](case-sensitive-handoff-review.pdf)3710字节及两张输入页图由本人查看，每页三种原始标识各一次，明确为人工阅读输入，不是业务事实。[真实基线](run311-case-insensitive-six-matches.jpg)只有默认六匹配，应用固定caseSensitive:false。
- [默认六处](run312-default-six-matches.jpg)、[大写两处](run312-upper-case-two-matches.jpg)/[跨第二页](run312-upper-case-page2.jpg)、[小写](run312-lower-case-two-matches.jpg)/[混合大小写](run312-mixed-case-two-matches.jpg)均实际页面/本人看图。唯一共享Checkbox将本地值送原PDF.js控制器，不复制算法或修改原文。
- [键盘恢复六处](run312-keyboard-restored-six.jpg)、[关闭再开保留选项](run312-reopen-retains-option.jpg)、[英文侧栏](run312-english-case-sidebar.jpg)/[Enter回绕](run312-english-enter-wrapped.jpg)、[独立默认状态](run312-independent-attachment-sidebar.jpg)/[独立精确高亮](run312-independent-exact-highlights.jpg)、[切换CSV再回PDF重置](run312-source-switch-resets-option-stable.jpg)均本人复核。
- [第三入口作品卡键盘](run312-artifact-expanded-case-keyboard.jpg)和[可见标签鼠标点击](run312-artifact-expanded-case-label-stable.jpg)通过；该旧PDF仅N01一处，不把它当六转二语义验收。[视觉记录](visual-review.json)列17张桌面结果、过渡帧及初期鼠标输入限制，不以失败/过渡帧充成功。
- [检查](focused-validation.json)：正常Node构建73秒、类型、两语言3475键、样式/公开接口/文档；私有初次编译器路径错误原日志保留并重跑正确包脚本。纯UI改动未增加镜像测试，无UI自动化。
- [真实只读任务和最终保护](run312-final-facts.json)、[退休](runtime-retirement.json)：四完整消息/两工具，旧53/113/46/34消息、全部旧输入/数据/作品和22下载/25规范资源保持；124版/9608令牌/idle/待处理0/丢弃0，候选30记忆行精确不变。8准确Sol流全部200/EOF、原exec退出0、成对目录/端口/本人页退休，原中文恢复。校对PDF留原项目路径作为第三保护参考，保持来源可读。

raw-evidence.zip逐成员直接与原scratch字节比较，展示文本仅规范换行/尾空白。完整请求、推理、消息、记忆、数据库、凭据/模型目录、历史ZIP及官方完整源码不归档。未修改依赖/原PDF/业务代码/数据库或发布版本。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(x['bytes']for x in manifest),'desktopScreens':len(visual['baseline']+visual['candidate'])}))
