from pathlib import Path
import json, sqlite3, socket, zipfile, shutil
from urllib.parse import urlparse

s = Path(__file__).parent
repo = Path('D:/myhexin-local/opencorvus')
slug = '2026-11-30-presentation-native-notes'
target = repo/'specs/artifacts'/slug
target.mkdir(parents=True, exist_ok=True)
def read(name):
    return json.loads((s/name).read_text(encoding='utf8'))
def save(name, value):
    (s/name).write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n', encoding='utf8')

joined = {'run306': {'originalExec':91018,'actualJoin':'62e0e9','actualExit':0}, 'run307': {'originalExec':8680,'actualJoin':'91dbab','actualExit':0}}
for label, join in joined.items():
    r = read(label+'-runtime.json')
    assert r['state']=='exited' and r['exitCode']==0 and r['providerDrain']['allReadersSettled'] and r['credentialCleanup']=='passed'
    assert read(label+'-tab-retired.json')['closed']
    for name in ['auth.json','models.json']:
        assert not (Path(r['root'])/'runtime/data'/name).exists()
    with socket.socket() as sock:
        sock.settimeout(1)
        assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port)) != 0
    save(label+'-original-handle.json',join)
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:
    assert (repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
outputs = read('retained-output-files.json')
for f in outputs['files']:
    assert (Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
north = Path(read('business-north.json')['directory'])
for p in (s/'preserved-code').iterdir():
    assert p.read_bytes()==(north/'reconciliation_tool'/p.name).read_bytes()
for f in read('protected-reference-pdfs.json'):
    assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
r = read('run307-runtime.json')
c = sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True)
c.row_factory = sqlite3.Row
for table, rows in read('run307-current-memory-rows-private.json').items():
    for row in rows:
        assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
for name in ['facts-run307.json','public-facts-run307.json','reference-facts-run307.json','native-candidate-facts.json']:
    assert read(name)['status']=='passed'
assert read('run307-candidate-facts.json')['status']=='passed_actual_delivery_downloads_and_protection'
validation = read('focused-validation.json')
validation['status']='passed_focused_native_and_real_business_desktop_acceptance'
validation['independentNativeRead']={'receipt':'f05b7f','actualExit':0,'operations':5,'notes':4,'language':'zh-CN','sourceBytes':24509}
validation['realTask']={'model':'openai/gpt-6.1-sol','streams':27,'completed':True,'authors':2,'finalArtifact':'art_g0VcPC5md001B4TdPA5u','nativeNotes':4,'noteLengths':[178,182,176,187]}
validation['nativeDownloads']={'PPTX':24509,'Markdown':2864,'originalIdentity':'exact','notes':'all four full strings in original order'}
save('focused-validation.json',validation)
visual={'status':'personally_reviewed','baseline':['run306-task-start.jpg','run306-native-notes-capability-gap.jpg'],'candidateInput':['run307-task-start.jpg'],'finalAccepted':['run307-slide1-expanded.jpg','run307-slide1-notes.jpg','run307-slide2-notes.jpg','run307-slide3-notes.jpg','run307-slide4-notes.jpg','run307-slide4-notes-hidden.jpg','run307-slide4-inline.jpg'],'supplemental':['run307-native-downloads-completed.jpg'],'excludedPrivateFrames':{'run307-slide1-inline.jpg':'scroll still showing earlier compaction; not slide acceptance','run307-task-current.jpg':'completion text and compaction instead of target artwork; not slide acceptance'},'observations':['Four actual source-derived slide bodies and four per-page notes personally viewed; source references, signed refund/zero/counting and error exits remain explicit.','Expanded notes panel shows complete separate text while preview remains readable; switching by next button and Right key changes source-derived corresponding note.','Disabling notes restores large body preview; closing expanded view preserves fourth-page position inline.','Actual native PPTX and Markdown download menu actions completed; independently compared original source bytes and four exact ordered note strings.'],'limits':['Desktop only; no UI automation added, modified or run.','No Microsoft PowerPoint application rendering/fidelity claim; pinned OfficeCLI1.0.158 and actual local-browser derived previews.','Three-page native lifecycle and four-page business case qualified; no claim of maximum40-page/full-rich-notes qualification.']}
save('visual-review.json',visual)
retirement={'status':'passed','runs':joined,'modelStreams':32,'baselineStreams':5,'candidateStreams':27,'model':'gpt-6.1-sol','allStreaming':True,'allReaders':'settled EOF','pairedCredentialsAndCataloguesRemoved':True,'portsRetired':[51472,50774],'tabsRetired':True,'presentationMessages':46,'baselinePrefix':26,'oldOfficeMessages':53,'oldNorthMessages':113,'oldRows':7601,'oldArtifacts':103,'oldPresentationArtifact':1,'primaryFiles':23,'completedTaskRows':23,'projectOutputs':5,'oldNativeDownloads':18,'newNativeDownloads':2,'oldCanonicalResources':13,'newDeliveredSourceAndRenders':5,'referencePDFs':2,'currentMemoryRows':34,'memory':read('run307-candidate-facts.json')['memory'],'pendingInputContract':'Both natural user inputs retained, original markdown/revision/123 coverage unchanged, exact lease settled; no dropped/ignored/cleared input.'}
save('runtime-retirement.json',retirement)
spec = repo/'specs/records/2026-11'/f'{slug}.md'
with spec.open('a',encoding='utf8',newline='\n') as f:
    f.write('''
## 最终真实业务、本人页面复核与退休

run307准确Sol完成自然请求，26→46完整消息，原26前缀精确不变，21工具完成。两次完整作者/检查/验证均成功；第一次语义复核补充第三页INPUT_ERROR（输入错误）与参数用法出口后重新作者/检查/验证，不把第一件当最终件。最终唯一交付art_g0VcPC5md001B4TdPA5u，《北仓接手讲解稿.pptx》24509字节、39部件、四页；实际验证/布局均零问题。bash（命令工具）仅读取真实检查结果计算字符数，无业务核对/测试/文件改写。实际Provider（模型服务）请求18/19/20中，最终验证工具结果各含四个真实input_image（模型图像输入）块；这证明模型获得最终四图，不以自述代替输入证据。

本人已在真实开发/ui查看四页正文和四页完整备注：标题/正文/来源脚注可读，备注独立在右侧纯文本区；按钮翻到第2页，再用真实Right方向键到第3/4页，对应备注随页变化。关闭备注后正文恢复大图，关闭展开回到会话卡仍为第4页。没有改UI源码、文案或新增UI测试。滚动中误名slide1-inline的画面仍为前段压缩记录，明确排除，不当第一页验收。七张最终主要画面、下载补充图及两张基线/一张输入画面由本人复核分类。

原生独立只读f05b7f五操作全部退出0：query全四页，再逐页get notes，实际文本与作者、inspect/validate、最终deliver、公开payload及本人所见逐页备注一致，语言均zh-CN，字符178/182/176/187。原生下载24509字节与实际交付源完全一致；2864字节Markdown包含四段原文各一次且页序一致。完整源副本五次只读前后字节精确保持。此处字节核对证明实际不可变原件身份，不作为源码摘要或功能替代。

旧Office53/北仓113完整消息、原26简报前缀、旧简报payload/下载、7601旧行/103旧作品、23主文件、九输入/三代码、五成果、18旧下载/13旧规范资源/两参考PDF、两已完成Task23行与59字节CSV均通过。新交付源及四图各自保留，不把中间作者原件混作最终件。记忆120版/9957令牌/capacity_reached/pending2/dropped0：相对run306的32行，30行完全相同，仅主文档文件时间/片段状态注意时间变化；原正文/版本/123覆盖一致、无租约，原待处理输入精确保留，新增本次自然输入file/chunk各一且完整Entry身份/正文一致，总34行。容量提示未确认、未清空或手工绕过，不宣称记忆已合并。

基线原91018/62e0e9与候选原8680/91dbab均实际退出0，分别5/27准确Sol流200/EOF，共32；不受32次旧上限限制。成对凭据/完整模型目录、两个本人页及51472/50774端口退休。原生读回与聚焦资格19测试38断言、最终三页原生生命周期1测试13断言、类型/profile/文档均通过。原用例样本缺color的首轮失败日志保留，修样本后真实重跑；另两次临时检查脚本输出假设错误只影响私有调查，已按真实对象结构纠正，不掩饰产品验收缺口。

[证据目录](../../artifacts/2026-11-30-presentation-native-notes/README.md)保留安全事实/真实源与图/聚焦日志及原字节归档；完整请求、推理、会话、记忆正文、数据库、凭据/模型目录、历史会话ZIP及官方完整源码留私有临时目录，不归档。未执行版本发布，无Microsoft PowerPoint应用像素一致性或40页最大规模承诺。完成范围提交/最新上游普通合并/全部待推审查与正常推送后继续下一批。
''')
names = ['prepare-facts.json','run306-baseline-facts.json','run306-gap-answer.md','run307-candidate-facts.json','run307-delivery.json','native-candidate-facts.json','native-candidate-receipts.json','native-candidate-query.json']
names += ['native-candidate-notes-'+str(i)+'.json' for i in range(1,5)]
names += ['native-notes-current-package-check.json','native-notes-normalization-facts.json','native-notes-receipts.json','native-notes-qualification-receipts.json','native-notes-normalized-expected.txt','notes-query-empty.json','notes-batch-normalized-set.json','notes-get-batch-normalized-page3.json','focused-validation.json','runtime-retirement.json','visual-review.json','run307-model-render-input-facts.json','run307-before-ui-facts.json','facts-run306.json','facts-run307.json','public-facts-run307.json','reference-facts-run307.json','stream-facts-run306.json','stream-facts-run307.json','run306-original-handle.json','run307-original-handle.json','qualification-tests.txt','native-lifecycle-tests-initial-input-error.txt','native-lifecycle-tests.txt','backend-typecheck.txt','profile-catalog-check.txt','check-candidate.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','native-candidate-notes.ts','finish.py','run307-final-source.pptx','run307-downloaded-notes.md']
names += ['run307-final-slide-'+str(i)+'.png' for i in range(1,5)]
names += visual['baseline']+visual['candidateInput']+visual['finalAccepted']+visual['supplemental']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED) as archive:
    for name in names:
        raw=(s/name).read_bytes()
        archive.writestr(name,raw)
        manifest.append({'name':name,'bytes':len(raw)})
        if Path(name).suffix in ['.jpg','.png','.pptx']:
            shutil.copyfile(s/name,target/name)
        else:
            text=raw.decode('utf-8-sig').replace('\r\n','\n')
            (target/name).write_text('\n'.join(line.rstrip() for line in text.splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip') as archive:
    for e in manifest:
        assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes'] for e in manifest),'identity':'each member compared directly with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(target/'README.md').write_text('''# PPTX原生讲者备注证据

对应[Recall、根因和实施](../../records/2026-11/2026-11-30-presentation-native-notes.md)。

- [基线真实能力缺口](run306-native-notes-capability-gap.jpg)：严格作者没有notes、安全包缺五类原生部件、交付没有源备注投影；[实际旧生产检查报错](native-notes-current-package-check.json)及[原生换行证据](native-notes-normalization-facts.json)支撑根因，不只依据模型回答。
- 当前唯一作者用原生set notes/lang，LF规范后保留空行、制表符、字面反斜线和XML字符。inspect/validate/最终交付均从实际PPTX query notes；沿既有安全文本备注区及Markdown导出，无平行备注输入或UI实现。
- [第一页正文](run307-slide1-expanded.jpg)、[备注1](run307-slide1-notes.jpg)/[2](run307-slide2-notes.jpg)/[3](run307-slide3-notes.jpg)/[4](run307-slide4-notes.jpg)、[隐藏备注后的正文](run307-slide4-notes-hidden.jpg)及[返回会话页序保留](run307-slide4-inline.jpg)均本人实际交互和看图。[视觉记录](visual-review.json)明确七主要结果、一下载补充、两基线/一输入；两个非目标私有帧排除。
- [独立原生读回](native-candidate-facts.json)、[四页实际query](native-candidate-query.json)及逐页get语言zh-CN：178/182/176/187字符原文与实际公开payload、页面和下载Markdown一致。[真实PPTX](run307-final-source.pptx)24509字节，[实际下载的Markdown](run307-downloaded-notes.md)2864字节；四张最终PNG保留。实际最终验证模型请求[各四图输入](run307-model-render-input-facts.json)，不是仅凭模型自述。
- [聚焦验证](focused-validation.json)：19测试38断言、最终实际三页原生生命周期1测试13断言、类型/profile和文档；首轮新增样本漏color的失败原日志保留，补样本后重跑。无UI源码变化，继续已交付main-DIsO9T78.js；未新增/修改/运行UI自动化。
- [真实候选事实](run307-candidate-facts.json)与[退休](runtime-retirement.json)：46消息保留原26完整前缀、21工具完成，两个作者版本最终一交付；53/113旧消息、7601旧行/103旧作品、全部旧输入/源/下载通过。34记忆行保留两个自然待处理输入，120版/9957令牌/capacity_reached/pending2/dropped0，无清空/忽略/手工绕过。
- 基线5流、候选27流全部准确gpt-6.1-sol/streaming/200/EOF，原exec均实际退出0，成对目录、端口、本人页退休。限定桌面、锁定OfficeCLI/本地浏览器；不宣称Microsoft PowerPoint应用像素一致或40页最大规模资格。

raw-evidence.zip逐成员与原scratch字节直接核对，展示文本仅规范换行/尾空白。完整请求/推理/消息/记忆/数据库/凭据/模型目录/历史ZIP及官方完整源码不归档。
''',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes'] for e in manifest),'screens':len(visual['baseline']+visual['candidateInput']+visual['finalAccepted']+visual['supplemental'])}))
