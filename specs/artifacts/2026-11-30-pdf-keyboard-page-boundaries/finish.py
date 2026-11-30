from pathlib import Path
import json,sqlite3,socket,zipfile
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path(r'D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-pdf-keyboard-page-boundaries'
def read(n):return json.loads((s/n).read_text(encoding='utf-8-sig'))
def save(n,v):(s/n).write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
labels=['run328','run329'];joins={label:read(label+'-original-handle.json')for label in labels}
for label,j in joins.items():
 r=read(label+'-runtime.json');assert j['actualExit']==0 and r['state']=='exited'and r['exitCode']==0 and read(label+'-process.json')['exitCode']==0 and read(label+'-tab-retired.json')['closed']
 assert r['credentialCleanup']=='passed'and r['providerDrain']['allReadersSettled']
 with socket.socket()as sock:assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
 for name in [label+'-ui-frozen-facts','facts-'+label,'public-facts-'+label,'reference-facts-'+label,'stream-facts-'+label]:assert read(name+'.json')['status']=='passed'
for name in ['package.json','bun.lock','packages/opencorvus/package.json','packages/overlay/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
c=sqlite3.connect((Path(read('run329-runtime.json')['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run327-current-memory-rows-private.json','original-project-rows.json','original-task-rows.json','original-south-rows-private.json']:
 for table,rows in read(name).items():
  for row in rows:
   key='id'if'id'in row else'task_id';assert dict(c.execute('select * from '+table+' where '+key+'=?',(row[key],)).fetchone())==row
business={read('business-'+side+'.json')['projectID']:Path(read('business-'+side+'.json')['directory'])for side in ['north','south']}
for f in read('accepted-canonical-resources.json'):
 root=list((business[f['reference']['url'].split('/')[2]]/'.opencorvus/.r/project/attachments').glob('*'));assert len(root)==1;assert(root[0]/f['saved']).read_bytes()==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in read('accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
for f in read('retained-output-files.json')['files']:assert(Path(read('retained-output-files.json')['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for p in(s/'preserved-code').iterdir():assert p.read_bytes()==(business[read('business-north.json')['projectID']]/'reconciliation_tool'/p.name).read_bytes()
screens=sorted(p.name for p in s.glob('run32[89]-*.jpg'))
visual={'status':'personally_reviewed','desktopScreens':screens,'baseline':['328 actual focused region, Fit page42%: PageDown stays1/3; toolbar Next reaches2/3 and PageUp stays2/3.','328 fit-width100% PageDown scrolls to same third-page final table and bullets; settled screenshot separately reviewed.'],'candidate':['329 Chinese focused region and selected text layer: physical PageDown1→2→3,PageUp3→2→1, first/last bounds and focus retained.','329 page-number draft2 remains independent of PageDown; Enter reaches actual2/3; Ctrl+F finds Li Qing9results, PageDown stays in query and Escape returns to original region.','329 fit-width100% retains native scrolling to third-page final rows and bullet text.','329 English all3 pages: actual page-key navigation both directions, first/last bounds, localized toolbar/help; native90degree rotation still navigates and original direction restored.','329 original7355-byte eight-page PDF opened in real file workbench: page keys1↔2; author annotation link retains focus after PageDown, Enter reaches actual7 Handoff checklist; fit-page PageDown reaches8 Closing the room and retains last-page bounds.','First third-page candidate screenshot caught partial canvas paint; second settled screenshot shows all source rows and bullets. No content-loss conclusion based on in-flight frame.'],'downloads':'2 exact original DOCX/PDF browser files plus3710-byte native PDF original; all45 old/new downloads preserved','limits':['Only actual desktop Chinese and English; no screen-reader speech or mobile claim.','Actual artifact and file-workbench consumers checked; ordinary attachment consumer audited through same component call site.','Fit-width/numeric zoom retains browser scrolling; new page keys apply only to Fit page.']};save('visual-review.json',visual)
retirement={'status':'passed','runs':joins,'streams':{label:read(label+'-runtime.json')['requests']for label in labels},'portsRetired':[urlparse(read(label+'-runtime.json')['url']).port for label in labels],'pairedCredentialAndCatalogueCleanup':True,'tabsRetired':True,'exactBusinessMessages':121,'snapshots':18,'originalRows':7601,'primaryFiles':23,'oldArtifacts':103,'canonicalResources':72,'nativeDownloads':45,'memoryRows':36,'memory':'all36 exact; south16/5954 idle0drop0coverage16, north126/9998 capacity original2/drop0coverage131'};save('runtime-retirement.json',retirement)
names=['prepare-facts.json','focused-validation.json','freeze-ui-run.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','check-downloads.py','check-extra-download.py','visual-review.json','runtime-retirement.json','run329-download-facts.json','finish.py']
for label in labels:names += [label+'-ui-frozen-facts.json',label+'-original-handle.json',label+'-tab-retired.json','facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
for f in read('run329-download-facts.json')['files']:
 name='native-downloads/'+f['filename'];p=s/name;p.parent.mkdir(exist_ok=True);p.write_bytes((s/'protected-native-downloads'/f['filename']).read_bytes());names.append(name)
names+=screens;assert len(names)==len(set(names));manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as z:
 for name in names:
  raw=(s/name).read_bytes();z.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)});p=target/name;p.parent.mkdir(parents=True,exist_ok=True)
  if name.startswith('native-downloads/')or Path(name).suffix in ['.jpg','.png','.pdf','.docx']:p.write_bytes(raw)
  else:p.write_text('\n'.join(x.rstrip()for x in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as z:
 for f in manifest:assert z.read(f['name'])==(s/f['name']).read_bytes()
(target/'native-downloads/.gitattributes').write_text('* -text whitespace=cr-at-eol\n',encoding='utf8')
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(f['bytes']for f in manifest),'identity':'each member compared directly with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8');save('archive-facts.json',{'status':'passed','members':len(manifest),'originalBytes':sum(f['bytes']for f in manifest),'desktopScreens':len(screens)});print(read('archive-facts.json'))
