from pathlib import Path
import json,sqlite3,socket,zipfile,re
from urllib.parse import urlparse
s=Path(__file__).parent
repo=Path('D:/myhexin-local/opencorvus')
target=repo/'specs/artifacts/2026-11-30-code-review-workflow'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
def save(name,value):(s/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
labels=['run330','run331']
joins={label:read(label+'-original-handle.json')for label in labels}
for label,joined in joins.items():
    r=read(label+'-runtime.json')
    assert joined['actualExit']==0 and r['state']=='exited' and r['exitCode']==0 and read(label+'-process.json')['exitCode']==0
    assert read(label+'-tab-retired.json')['retired'] and r['credentialCleanup']=='passed' and r['providerDrain']['allReadersSettled']
    with socket.socket()as sock:assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
    for name in [label+'-ui-frozen-facts','facts-'+label,'public-facts-'+label,'reference-facts-'+label,'stream-facts-'+label]:assert read(name+'.json')['status']=='passed'
assert read('run331-code-frozen-facts.json')['status']=='passed'
for name in ['package.json','bun.lock','packages/opencorvus/package.json','packages/overlay/package.json','specs/records/2026-10/README.md']:assert (repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
runtime=read('run331-runtime.json')
c=sqlite3.connect((Path(runtime['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run327-current-memory-rows-private.json','run330-code-memory-private.json','original-project-rows.json','original-task-rows.json','original-south-rows-private.json']:
    for table,rows in read(name).items():
        for row in rows:
            key='id'if'id'in row else'task_id'
            assert dict(c.execute('select * from '+table+' where '+key+'=?',(row[key],)).fetchone())==row
business={read('business-'+side+'.json')['projectID']:Path(read('business-'+side+'.json')['directory'])for side in ['north','south']}
for f in read('accepted-canonical-resources.json'):
    roots=list((business[f['reference']['url'].split('/')[2]]/'.opencorvus/.r/project/attachments').glob('*'));assert len(roots)==1
    assert (roots[0]/f['saved']).read_bytes()==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in read('accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
outputs=read('retained-output-files.json')
for f in outputs['files']:assert (Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for p in(s/'preserved-code').iterdir():assert p.read_bytes()==(business[read('business-north.json')['projectID']]/'reconciliation_tool'/p.name).read_bytes()
code=read('code-project.json')
for f in read('run330-code-frozen-facts.json')['files']:assert (Path(code['directory'])/f['path']).read_bytes()==(s/'code-project-after'/f['path']).read_bytes()
screens=sorted(p.name for p in s.glob('run33[01]-*.jpg'))
assert len(screens)==21
visual={'status':'personally_reviewed','desktopScreens':screens,'baseline':['Real Code launcher→existing directory projects restore the documented project preference; recorded as an investigated observation, excluded from product changes.','Real Sol task15 messages/13 completed tools; actual3 file edit receipts and +161/-2, source/current-file links and Chinese space-path CSV reading/find.','Focused recorded code body Ctrl+F actually opens outer conversation search; original screenshot establishes the missing local reader.'],'candidate':['Chinese recorded code Ctrl+F opens local version reader and focuses native Find. Modified Decimal lookup and actual Next reach line22; Original finds deleted NotImplementedError on line5 of exact old source.','Native regex invalid [ gives the existing localized invalid-expression feedback; valid correction recovers. Escape first closes Find, then CodeMirror collapses its selection, then Dialog closes and returns to the original comparison region.','Real unsaved code comment creates disk/draft comparison with44 collapsed unchanged lines. Nested reader labels are Disk snapshot/Current draft; finds actual draft line51 and disk Decimal at hidden original line5, Go to line22 works. Inner Close returns to the original Find version text button, outer44-line context remains collapsed.','Own temporary draft is undone through the original editor; No unsaved changes and original disk bytes confirmed.','Actual Settings language switch to English: README Modified Chinese refund text searched, Original exact3-line text viewed. Actual added93-line test record opens a fresh query and finds test_original_sample on line37.','English final result file keeps authored Chinese name/content,4/22.00 output and actual Download56-byte CSV.'],'limits':['Desktop Chinese/English only; no screen-reader speech or mobile claim.','Real main Review and nested file-workbench comparisons checked. Inline Tool/individual edit consumers share the same renderer and were audited; no separate live claim.','Rename previousPath/openPath identities were audited through the existing contract; no new rename performed this batch.','Some immediate search screenshots precede the final compositor frame; separately captured settled Next and CSV find show actual final selection.']}
save('visual-review.json',visual)
retirement={'status':'passed','runs':joins,'streams':{label:read(label+'-runtime.json')['requests']for label in labels},'portsRetired':[urlparse(read(label+'-runtime.json')['url']).port for label in labels],'pairedCredentialAndCatalogueCleanup':True,'tabsRetired':True,'snapshots':18,'codeSnapshots':1,'exactBusinessMessages':121,'codeMessages':15,'originalRows':7601,'primaryFiles':23,'oldArtifacts':103,'canonicalResources':72,'nativeDownloads':46,'memoryRows':36,'codeMemoryRows':2,'codeFiles':7,'memory':'old36 and new Code2 exact; south16/5954 idle0drop0coverage16, north126/9998 capacity original2/drop0coverage131'}
save('runtime-retirement.json',retirement)
html=(repo/'packages/overlay/dist-vite/index.html').read_text(encoding='utf8')
assets=[{'name':name,'bytes':(repo/'packages/overlay/dist-vite'/name).stat().st_size}for name in re.findall(r'(assets/[^" ]+\.(?:js|css))',html)]
save('focused-validation.json',{'status':'passed','positiveNonUI':{'originalExec':'07c450','tests':17,'assertions':3049,'files':['text-comparison','search-cursor','code-editor-search-outcome'],'meaning':'actual immutable states/cursors and comparison ranges; no DOM/view/UI tests'},'realCodePython':{'receipt':'0f96bd','tests':3,'cliExit':0,'count':4,'net':'22.00','csvBytes':56,'sourceBytes':140},'typeI18nCss':{'originalExec':68952,'join':'f53c01','actualExit':0,'locales':2,'keys':3479,'cssReferences':9498},'nodeViteAndRenderer':{'pipelineExec':89258,'finalJoin':'a330f2','actualExit':0,'buildSeconds':60,'publicAssignments':1,'declaredGlobals':1,'assets':assets},'docs':{'receipt':'7ed39c','operations':354,'groups':26,'architectureDocuments':20},'firstTypeFailure':'DialogProps has no onKeyDown; handled on existing content div and original full checks rerun successfully'})
names=['prepare-facts.json','focused-validation.json','freeze-ui-run.py','check-code-freeze.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','visual-review.json','runtime-retirement.json','run330-code-task-prompt.txt','run330-code-independent-facts.json','run330-code-frozen-facts.json','run331-code-frozen-facts.json','recorded-code-comparison-facts.json','run331-download-facts.json','finish.py']
for label in labels:names += [label+'-ui-frozen-facts.json',label+'-original-handle.json',label+'-tab-retired.json','facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
for f in read('run331-download-facts.json')['files']:
    name='native-downloads/'+f['filename'];p=s/name;p.parent.mkdir(exist_ok=True);p.write_bytes((s/'protected-native-downloads'/f['filename']).read_bytes());names.append(name)
for folder in ['code-project-before','code-project-after']:names += [p.relative_to(s).as_posix()for p in(s/folder).rglob('*')if p.is_file()]
names+=screens;assert len(names)==len(set(names));manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
    for name in names:
        raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
        if name.startswith(('code-project-before/','code-project-after/')):continue
        p=target/name;p.parent.mkdir(parents=True,exist_ok=True)
        if name.startswith('native-downloads/')or Path(name).suffix in ['.jpg','.png']:p.write_bytes(raw)
        else:p.write_text('\n'.join(line.rstrip()for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
    for item in manifest:assert archive.read(item['name'])==(s/item['name']).read_bytes()
(target/'native-downloads/.gitattributes').write_text('* -text whitespace=cr-at-eol\n',encoding='utf8')
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(item['bytes']for item in manifest),'identity':'each member compared directly to original scratch bytes; code before/after only in exact raw archive'},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
save('archive-facts.json',{'status':'passed','members':len(manifest),'originalBytes':sum(item['bytes']for item in manifest),'desktopScreens':len(screens)})
print(json.dumps(read('archive-facts.json')))
