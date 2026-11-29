from pathlib import Path
import json,sqlite3,socket,zipfile,shutil,subprocess
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');slug='2026-11-30-handoff-presentation-delivery';target=repo/'specs/artifacts'/slug
read=lambda n:json.loads((s/n).read_text(encoding='utf-8'))
joined={'run301':{'originalExec':63501,'actualJoin':'51f3f9','actualExit':0},'run302':{'originalExec':47045,'actualJoin':'3bc838','actualExit':0}}
for label,join in joined.items():
 r=read(label+'-runtime.json');p=read(label+'-process.json');assert r['state']==p['state']=='exited' and r['exitCode']==p['exitCode']==0 and r['providerDrain']['allReadersSettled'] and r['credentialCleanup']=='passed';assert read(label+'-tab-retired.json')['closed']
 for name in ['auth.json','models.json']:assert not(Path(r['root'])/'runtime/data'/name).exists()
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
 (s/(label+'-original-handle.json')).write_text(json.dumps(join,indent=2)+'\n',encoding='utf8')
subprocess.run(['python',str(s/'audit-streams.py'),'run301','run302'],check=True)
for n in ['candidate-acceptance.json','facts-run301.json','facts-run302.json','public-facts-run302.json','reference-facts-run302.json','focused-validation.json']:assert read(n)['status']=='passed'
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
r=read('run302-runtime.json');c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for table,rows in read('final-memory-rows-private.json').items():
 for row in rows:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
retirement={'status':'passed','runs':joined,'modelStreams':28,'baselineStreams':22,'candidateStreams':6,'businessMessages':{'oldOffice':53,'oldNorth':113,'presentation':23},'protectedOldRows':7601,'oldArtifacts':103,'protectedPrimaryFiles':23,'protectedTaskRows':23,'projectDeliverables':5,'nativeDownloads':18,'canonicalResources':13,'referencePDFs':2,'memoryRows':30,'memory':read('candidate-acceptance.json')['memory'],'pairedCredentialsRemoved':True,'portsRetired':True,'tabsRetired':True}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
visual={'status':'personally_reviewed','baselineScreens':[p.name for p in sorted(s.glob('run301-slide*.jpg'))],'candidateScreens':[p.name for p in sorted(s.glob('run302-*.jpg'))],'observations':['All four actual presentation slides expanded and personally reviewed; native Chinese text/shapes are readable and complete.','Native PPTX download exact final canonical17042bytes; four rendered page resources1280x720.','Candidate model table returns four actual third-slide native paths, font sizes, coordinates and first sentences exactly.','Native horizontal scroll reaches final excerpt column; long numeric table allocation is a density follow-up, not missing data.','Existing third-slide expanded preview personally revisited after read-only inspect; actual artifact/source/render bytes preserved.'],'limits':['First authoring attempt had four native overflow findings, second one; third passed. Missing inspection content does not prove it caused those layout failures.','Depth2 exposes current authored flat elements; no comprehensive claim for arbitrary grouped shapes or run-level rich text.','Wide model table density reserved for next batch; current native scrolling works.']}
(s/'visual-review.json').write_text(json.dumps(visual,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
validation=read('focused-validation.json');validation['documents']={'receipt':'302fe7','operations':354,'groups':26,'currentArchitecture':20};validation['servedUI']={'asset':'main-CShU5VoH.js','bytes':2675765,'identity':'exact existing dist-vite bytes; UI source unchanged'}
(s/'focused-validation.json').write_text(json.dumps(validation,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
spec=repo/'specs/records/2026-11'/f'{slug}.md'
with spec.open('a',encoding='utf8',newline='\n')as f:f.write('''
## 实施与真实候选验收

- 已按唯一方案接入原生只读get/depth2；沿当前会话授权、隔离工作区、同一runOfficeCli及剩余预算/取消。保留包三项事实；Tool缩进JSON返回完整content，既有截断文件/read恢复，无新参数/新协议/配置/数据库或UI改动。统一工具说明、presentation参考和唯一生成载荷，04-extensions同步。
- 聚焦正向资格19测试/37断言：原58173/ef6087退出0；真实OfficeCLI1.0.158生命周期1测试/10断言：原18110/792437退出0，验证生产工具原生路径、完整中英文字/多行、32pt/18pt、几何和精确原件字节。后端类型原55153/6989b3退出0；profile目录cee66a、文档302fe7（354操作/26组、20架构）通过。UI未变，实际既有main-CShU5VoH.js2675765字节一致；未新增/修改/运行UI自动化。
- run302在同一简报会话原生输入只读检查任务，19→23消息，原19完整对象一致；新增inspect/read两完成工具及最终回答。完整原生检查78850字节/1935行经实际Tool结果文件读取，content与独立原生读取的76311字节对象完全一致；真实Provider请求证据11处命中原生路径/说明。不是依据旧作者计划或图片猜测。
- 第三页四正文路径100024/100025/100026/100027、21/21/21/19pt、x2.3cm、y4.8/7.6/10.4/13.2cm、宽29cm、高2.6/2.6/2.6/2.9cm及四条开头句逐项吻合原件；四页960×540pt。实际截图本人查看回答、横向滚动后摘录列、原交付第三页展开。模型宽表最后一列需横向滚动，真实手势可达；阅读密度作为下一批调查，不在本批扩改共享样式。
- 候选13规范资源/18原生下载、作品payload（实际载荷）/下载身份、Office53/旧北仓113消息完整保持；23原文件/7601旧行/103旧作品、两完成Task23行/59字节CSV检查通过。新增自然输入正常整理：119→120、9957令牌、idle、pending0/dropped0、无租约；覆盖记录精确追加msg_b1e00a8e-f903-4564-a292-1a96eae1624d，原30行中28完全一致，只有北仓正文文件更新时间与正文片段内容/令牌/时间更新。不是调度异常，也不声称全部记忆原字节保持。
- run301原63501/51f3f9与run302原47045/3bc838均真实退出0，共22+6=28准确gpt-6.1-sol流200/EOF（流结束），成对凭据/模型目录、端口、本人页全部退休。当前交付范围无Release/版本更新。
- [证据目录](../../artifacts/2026-11-30-handoff-presentation-delivery/README.md)保留原生结果、正向验证、八张实际截图与安全事实；raw-evidence.zip每一成员均与原scratch（隔离验收临时目录）字节核对。完整请求/推理、会话导出、记忆正文、数据库、凭据及模型目录不归档。
''')
names=['prepare-facts.json','candidate-acceptance.json','focused-validation.json','runtime-retirement.json','visual-review.json','run301-baseline-facts.json','run301-native-download-facts.json','run301-memory-organization-facts.json','run301-business-request.txt','run302-business-request.txt','run302-final-answer.md','run302-actual-provider-evidence.json','expected-third-slide-frames.json','native-inspection-receipts.json','native-depth2-receipts.json','native-final-receipts.json','native-pptx-view-text.json','native-pptx-get-root-depth2.json','native-final-pptx-tree.json','run302-complete-native-inspection.json','facts-run301.json','facts-run302.json','public-facts-run302.json','reference-facts-run302.json','stream-facts-run301.json','stream-facts-run302.json','run301-original-handle.json','run302-original-handle.json','qualification-tests.txt','native-lifecycle-tests.txt','backend-typecheck.txt','profile-catalog-check.txt','check-protection.py','check-public.py','check-reference.py','check-candidate.py','audit-streams.py','finish.py']+visual['baselineScreens']+visual['candidateScreens']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith('.jpg'):shutil.copyfile(s/name,target/name)
  else:(target/name).write_text('\n'.join(line.rstrip()for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for entry in manifest:assert archive.read(entry['name'])==(s/entry['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes']for e in manifest),'identity':'each member compared to original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# 北仓接手简报交付与原件检查证据

对应[Recall、根因、方案及验收](../../records/2026-11/2026-11-30-handoff-presentation-delivery.md)。

- 真实准确Sol先完成四页原生PPTX交付，再只读检查实际第三页。[第一](run301-slide1-expanded.jpg)、[第二](run301-slide2-expanded.jpg)、[第三](run301-slide3-expanded.jpg)、[第四](run301-slide4-expanded.jpg)页均实际展开并由本人查看。[原生下载事实](run301-native-download-facts.json)确认17042字节规范原件一致。
- 本批产品补齐PPTX inspect原生内容，不只返回包摘要。[完整实际Tool输出](run302-complete-native-inspection.json)与[独立原生读取](native-final-pptx-tree.json)的content相同；[最终回答](run302-final-answer.md)、[四框期望](expected-third-slide-frames.json)和[候选检查](candidate-acceptance.json)逐项核对路径/文字/字号/几何。旧计划没有这些原生ID；[实际Provider证据](run302-actual-provider-evidence.json)仅保留真实输入命中位置，不归档请求正文/推理。
- 本人实际查看[回答](run302-native-inspection-answer.jpg)、[横向滚动后的摘录](run302-native-inspection-answer-right.jpg)及[保留的第三页展开](run302-slide3-preserved-expanded.jpg)。宽表格内容可实际横向到达，阅读密度留待下一批；[视觉记录](visual-review.json)明确覆盖和限制。
- [聚焦验证](focused-validation.json)：19资格/37断言、1真实OfficeCLI生命周期/10断言、后端类型、profile及文档通过。没有新增/修改/运行UI自动化，UI源码未变，实际既有构建资源一致。
- [退休](runtime-retirement.json)记录原63501/51f3f9及47045/3bc838均退出0，22+6准确Sol流全200/EOF，成对目录/端口/专用页退休。7601旧行、103旧作品、23原文件、两完成Task23行/59字节CSV、旧53/113消息、18下载/13规范资源保护通过。记忆正常消费旧待处理和自然新输入，117→119→120，最终30行/idle/pending0/dropped0；不是32行原字节不变。

raw-evidence.zip逐成员对上原scratch字节；展示文本仅规范换行和尾空白。完整请求/推理、完整会话、记忆正文、凭据、模型目录、数据库和完整历史ZIP不归档。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes']for e in manifest),'screens':len(visual['baselineScreens'])+len(visual['candidateScreens'])},ensure_ascii=False))
