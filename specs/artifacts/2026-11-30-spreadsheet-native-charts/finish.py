from pathlib import Path
import json,sqlite3,socket,zipfile,shutil
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');slug='2026-11-30-spreadsheet-native-charts';target=repo/'specs/artifacts'/slug
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
def save(name,value):(s/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
joined={label:read(label+'-original-handle.json') for label in ['run308','run309','run310']}
for label,join in joined.items():
    r=read(label+'-runtime.json');assert r['state']=='exited' and r['exitCode']==join['actualExit']==0 and r['credentialCleanup']=='passed' and r['providerDrain']['allReadersSettled']
    assert read(label+'-tab-retired.json')['closed']
    for name in ['auth.json','models.json']:assert not (Path(r['root'])/'runtime/data'/name).exists()
    with socket.socket() as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert (repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
outputs=read('retained-output-files.json')
for f in outputs['files']:assert (Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
north=Path(read('business-north.json')['directory'])
for p in (s/'preserved-code').iterdir():assert p.read_bytes()==(north/'reconciliation_tool'/p.name).read_bytes()
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
for f in read('accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
roots=list((north/'.opencorvus/.r/project/attachments').glob('*'));assert len(roots)==1
for f in read('accepted-canonical-resources-final.json'):assert (roots[0]/f['saved']).read_bytes()==(s/'protected-canonical-resources'/f['saved']).read_bytes()
c=sqlite3.connect((Path(read('run310-runtime.json')['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run310-current-memory-rows-private.json','original-project-rows.json','original-task-rows.json']:
    for table,rows in read(name).items():
        for row in rows:
            key='id' if 'id' in row else 'task_id';assert dict(c.execute('SELECT * FROM '+table+' WHERE '+key+'=?',(row[key],)).fetchone())==row
for name in ['facts-run310.json','public-facts-run310.json','reference-facts-run310.json']:assert read(name)['status']=='passed'
assert read('run310-final-facts.json')['status']=='passed_actual_delivery_native_downloads_and_protection'
validation=read('focused-validation-progress.json');validation['status']='passed_focused_native_and_real_business_desktop_acceptance';validation['UI']='Actual native desktop: both final pages, next/keyboard page input, whole-page fit, source and PDF downloads personally reviewed; no UI automation or UI source change';validation['realTask']={'baselineStreams':10,'intermediateStreams':18,'finalStreams':13,'exactModel':'openai/gpt-6.1-sol','sourceBytes':7785,'sourceAnchor':'A8:H24','nativeFormulaCells':8,'finalTaskAuthorCalls':0,'messages':34};save('focused-validation.json',validation)
visual={'status':'personally_reviewed','baseline':['run308-project-initial.jpg','run308-task-start-stable.jpg','run308-native-chart-capability-gap.jpg','run308-gap-memory-settled.jpg'],'intermediate':['run309-task-start-stable.jpg','run309-authored-repair-whole-sheet2-stable.jpg'],'finalAccepted':['run310-final-detail-desktop.jpg','run310-final-summary-desktop.jpg','run310-final-keyboard-detail.jpg','run310-final-download-menu.jpg','run310-final-summary-reconfirmed.jpg'],'excludedPrivateFrames':{'run308-task-start.jpg':'composer transition','run309-task-start.jpg':'composer transition','run309-authored-repair-sheet2-desktop.jpg':'only upper page; cannot prove entire chart','run309-authored-repair-whole-sheet2-desktop.jpg':'fit-page first repaint still at100%','run310-task-start.jpg':'input stage, not final artifact acceptance'},'observations':['Intermediate first preview covers total despite native A8 anchor; model moved source anchor to A12 and delivered readable intermediate, which does not solve shared renderer.','Final source equals original7785 bytes with A8:H24; whole-page actual desktop shows total6/17.65 above complete chart, negative refund and zero sample category.','Detail page shows all six exact CSV rows; native next and keyboard page input work. Both native downloads match actual final source/PDF bytes.','Pinned native readback confirms eight real formulas and chart refs; actual model tool input contains two final page images.'],'limits':['Desktop only, no UI automation.','Native HTML drawing dimensions retained; native get width and HTML width are different measures, not asserted equal. No Microsoft Excel client rendering, manual editing or recalculation claim.','Eight-sheet two-chart qualification and two-sheet business accepted; no maximum four-charts/40-row visual claim.']};save('visual-review.json',visual)
retirement={'status':'passed','runs':joined,'modelStreams':41,'streamCounts':[10,18,13],'model':'gpt-6.1-sol','allStreaming':True,'allReaders':'settled EOF','pairedCredentialsAndCataloguesRemoved':True,'portsRetired':[49658,56101,55447],'tabsRetired':True,'messages':{'oldOffice':53,'oldNorth':113,'oldPresentation':46,'currentWorkbook':34},'oldRows':7601,'oldArtifacts':103,'primaryFiles':23,'completedTaskRows':23,'projectOutputs':5,'nativeDownloads':22,'canonicalResources':25,'referencePDFs':2,'currentMemoryRows':30,'memory':read('run310-final-facts.json')['memory'],'coverage':'original123 plus five naturally processed user inputs in order, now128; no lease/drop/manual acknowledgement'};save('runtime-retirement.json',retirement)
spec=repo/'specs/records/2026-11'/f'{slug}.md'
with spec.open('a',encoding='utf8',newline='\n') as f:f.write('''
## 最终同一原件的真实验收、保护与退休

最终原生生命周期原60526/93bd47实际退出0：1测试931断言，183.10秒，运行器186.75秒；八工作表、两张原生图、公式/负值/零/特殊表名、当前xlsx-layout@2实际作者→检查→验证→授权交付均通过。最终后端类型原51621/07711e退出0；计划118测试132断言原ad164b通过。初次新测试的引用预期错误及旧外层180秒预算失败日志均保留，改为真实语法预期及由既有profile操作预算推导的240秒外层预算后重跑，不扩产品120秒/80MiB限额。

run310本人通过真实页面在原会话自然请求只读复核最初7785字节A8:H24原件，原23→34完整消息、旧23逐对象精确前缀保持，9工具完成（5技能/1检查/1验证/1读取/1交付），本次无作者操作。最终art_g0VcPVMsZ00uy9O05z5A源与第一作者、独立原生副本、公开附件、实际下载均逐字节一致。两表原21/15单元格、六记录/八原生公式，类型汇总3/23.65、2/-6、1/0、总6/17.65；原生图类别引用类型汇总!$A$2:$A$4、数值引用$C$2:$C$4、系列带符号净额、中文语言、锚点A8:H24。dd51ec四次独立原生读回实际退出0，单元格/公式与生产inspect一致、validate零错误。

本人实际展开并看完明细页和整页汇总，真实下一页和键盘页码输入均成功；合计行完整，图从真实第8行开始，负柱/零类别/图例/底部没有遮挡或裁切。实际菜单点击下载Excel7785字节及PDF159188字节，dffcd8独立核对与最终交付完全一致。当前renderer为157.0.8103.38; xlsx-layout@2；验证与交付两张PNG的身份一致，PDF因每次实际生成元数据不同不要求验证版与交付版字节相同，只核对实际下载等于最终交付PDF。实际模型请求9/10/11/12的验证工具输入每次含两张input_image，不只凭自述判定看图。

run308/309/310共10/18/13=41个准确Sol流，全部streaming/200/EOF，读者正常结束。原38808/088e02、95937/bcc43a、57110/f53ebc分别实际退出0；成对凭据与完整模型目录、49658/56101/55447端口和三个本人页均正常退休，不改用户应用。7601旧行/103旧作品、23主文件、两已完成Task23行/59字节CSV、旧53/113/46完整消息、两演示作品及中间Excel作品payload/下载、九输入/三代码、五成果/20旧下载/18旧规范资源/两参考PDF均保持。最终接受22下载、25去重规范资源，中间作品保留。记忆从120版容量注意/两个待处理经真实自然处理到121/122/123版，最终9882令牌/idle/pending0/dropped0，30行中28其他行精确保持；覆盖原123加五次自然输入按序到128，无租约、无手工确认/忽略/清空。

私有探查克隆脚本曾共用followup回执文件名，后续读取覆盖了那一份元数据，原始六操作stdout/stderr仍保留；已改独立文件名，归档不把被覆盖文件当原始followup回执。最终独立四操作回执run310-native-receipts完整。私有检查器初次误找模型输出目录、初次把真实列表输出当JSON字符串，分别按真实路径/结构纠正重跑；均无产品或业务数据改写。prepare曾漏复制两Task前值文件，补齐原始文件并重跑原checker；失败如实记录。

只限定锁定OfficeCLI/原生HTML绘图审阅尺寸，无Microsoft Excel客户端像素、手动改写/重算或最大四图/40行视觉资格承诺；无UI源码变更/自动化测试/版本发布。安全证据见[目录](../../artifacts/2026-11-30-spreadsheet-native-charts/README.md)，完整请求/推理/消息/记忆/数据库/凭据/模型目录/历史ZIP及官方完整源码只留私有临时目录。接着范围提交、最新上游普通合并、全部待推审查与正常推送，独立远端/工作区/原字节复核后进入下一批。
''')
names=['prepare-facts.json','native-chart-investigation-facts.json','native-chart-current-package-check.json','native-chart-receipts.json','native-chart-get.json','native-chart-query.json','native-chart-validate.json','native-chart-issues.json','native-chart-explicit-get.json','native-chart-cache-get.json','native-chart-cache-cells.json','native-chart-sheet-depth1.json','native-chart-root-depth2.json','native-chart-followup-render.json','native-chart-reflow-fixed-facts.json','native-chart-reflow-fixed-render.json','quoted-range-native-chart-batch.json','quoted-range-native-chart-batch.stderr.txt','quoted-range-native-chart-receipts.json','run308-baseline-facts.json','run309-intermediate-facts.json','run309-validation-1.json','run309-validation-2.json','run309-delivery.json','run310-before-ui-facts.json','run310-final-facts.json','run310-inspection.json','run310-validation.json','run310-delivery.json','run310-native-receipts.json','run310-native-detail.json','run310-native-summary.json','run310-native-chart.json','run310-native-validation.json','run310-new-native-downloads.json','run310-model-render-input-facts.json','focused-validation.json','runtime-retirement.json','visual-review.json','facts-run310.json','public-facts-run310.json','reference-facts-run310.json','native-lifecycle-tests-initial-reference-expectation.txt','native-lifecycle-tests-initial-harness-timeout.txt','native-lifecycle-tests-before-renderer-fix.txt','native-lifecycle-tests.txt','backend-typecheck-final.txt','check-run310.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','native-final-source-review.ts','finish.py','run309-candidate-source.xlsx','run309-candidate-sheet-2.png','run309-authored-repair-source.xlsx','run309-authored-repair-sheet-2.png','run310-final-source.xlsx','run310-final-preview.pdf','run310-final-sheet-1.png','run310-final-sheet-2.png','native-chart-followup/office-unit-2.png','native-chart-reflow-fixed/office-unit-2.png']
for label in joined:names += ['stream-facts-'+label+'.json',label+'-original-handle.json',label+'-tab-retired.json']
names += visual['baseline']+visual['intermediate']+visual['finalAccepted'];assert len(names)==len(set(names));manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED) as archive:
    for name in names:
        raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
        dest=target/name;dest.parent.mkdir(parents=True,exist_ok=True)
        if Path(name).suffix in ['.jpg','.png','.xlsx','.pdf']:dest.write_bytes(raw)
        else:dest.write_text('\n'.join(line.rstrip() for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip') as archive:
    for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes'] for e in manifest),'identity':'each member compared directly with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# Excel原生汇总图表证据

对应[Recall、根因、方案和结果](../../records/2026-11/2026-11-30-spreadsheet-native-charts.md)。

- [原生调查](native-chart-investigation-facts.json)证明真实单元格引用/公式缓存/负值/零/特殊表名；[旧包检查拒绝](native-chart-current-package-check.json)及实际sheet/chart读回支撑作者、安全部件、共享读取缺口。现沿唯一原生batch作者与检查/交付，不复制图表数据。
- [基线缺口页面](run308-native-chart-capability-gap.jpg)；[最初错误预览](run309-candidate-sheet-2.png)遮合计，[模型移动锚点的中间件](run309-authored-repair-whole-sheet2-stable.jpg)只作为过程。原生HTML绝对坐标在既有可见表名/自动行高重排后脱离源格；唯一转换器按真实源格重绑定起点、保留原生HTML绘图尺寸、完整外框，xlsx-layout@2。
- [最终明细页](run310-final-detail-desktop.jpg)、[最终整页汇总图](run310-final-summary-reconfirmed.jpg)、[键盘翻回明细](run310-final-keyboard-detail.jpg)、[真实下载菜单](run310-final-download-menu.jpg)均本人真实交互和看图；[视觉记录](visual-review.json)明确中间/最终与排除帧。A8锚点不变，合计6/17.65、负柱、零类别、图例和底部完整。
- [实际最终Excel](run310-final-source.xlsx)7785字节与第一原件完全相同，[最终PDF](run310-final-preview.pdf)159188字节和两张实际PNG均保留。[四次独立原生读取](run310-native-receipts.json)、[源格/公式](run310-inspection.json)及[图表](run310-native-chart.json)确认八原生公式和真实引用；[最终事实](run310-final-facts.json)核对实际下载与原件/交付同一身份。[实际模型图片输入](run310-model-render-input-facts.json)不是模型自述。
- [聚焦检查](focused-validation.json)：118测试132断言、最终八表原生生命周期1测试931断言、类型/profile/文档。两次初期新增测试预期/外层预算失败及修正后原日志保留；没有UI自动化或UI源码变化。
- [退休](runtime-retirement.json)：41准确Sol流全200/EOF、三个原exec退出0、成对目录/端口/本人页退休；旧数据和作品保护通过，最终22下载/25规范资源。正常记忆123版/9882令牌/idle/待处理0/丢弃0、128覆盖，未手工清空或绕过。

raw-evidence.zip每成员直接与原scratch字节核对，展示文本仅规范换行/尾空白。完整请求、推理、消息、记忆、数据库、凭据/模型目录、历史ZIP、被覆盖的followup元数据和官方完整源码不归档。限定桌面和锁定原生工具，不承诺Microsoft Excel客户端像素一致/手工编辑重算或最大规模视觉资格。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes'] for e in manifest),'screens':len(visual['baseline']+visual['intermediate']+visual['finalAccepted'])}))
