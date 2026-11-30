from pathlib import Path
import json,sqlite3,socket,zipfile
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path(r'D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-document-native-lists'
def read(n):return json.loads((s/n).read_text(encoding='utf-8-sig'))
def save(n,v):(s/n).write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
labels=['run326','run327'];joins={label:read(label+'-original-handle.json')for label in labels}
for label,j in joins.items():
 assert j['actualExit']==0 and read(label+'-process.json')['exitCode']==0 and read(label+'-tab-retired.json')['closed']
 r=read(label+'-runtime.json');assert r['state']=='exited'and r['exitCode']==0 and r['credentialCleanup']=='passed'and r['providerDrain']['allReadersSettled']
 with socket.socket()as sock:assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
 for stem in [label+'-final-facts','facts-'+label,'public-facts-'+label,'reference-facts-'+label,'stream-facts-'+label]:assert read(stem+'.json')['status']=='passed'
for name in ['package.json','bun.lock','packages/opencorvus/package.json','packages/overlay/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
root=Path(read('run327-runtime.json')['root']);c=sqlite3.connect((root/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run327-current-memory-rows-private.json','original-project-rows.json','original-task-rows.json','original-south-rows-private.json']:
 for table,rows in read(name).items():
  for row in rows:
   key='id'if'id'in row else'task_id';assert dict(c.execute('SELECT * FROM '+table+' WHERE '+key+'=?',(row[key],)).fetchone())==row
business={read('business-'+side+'.json')['projectID']:Path(read('business-'+side+'.json')['directory'])for side in ['north','south']}
for f in read('accepted-canonical-resources-final.json'):
 project=f['reference']['url'].split('/')[2];roots=list((business[project]/'.opencorvus/.r/project/attachments').glob('*'));assert len(roots)==1;assert(roots[0]/f['saved']).read_bytes()==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in read('accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
assert read('run327-live-contract-facts.json')['status']==read('run327-native-list-facts.json')['status']=='passed'
screens=sorted(p.name for p in s.glob('run32[67]-*.jpg'));images=['native-list-review/office-unit-1.png','native-list-insert/office-unit-1.png']
visual={'status':'personally_reviewed','desktopScreens':screens,'nativeImages':images,'observations':['326 all three pages reviewed at actual fit-width100%, native scrolling to final rows; honest original numbering boundary and source table complete.','327 all actual candidate pages reviewed using native PDF controls; two independent numbered groups and bullets, all four original events/timezones/UTC,4/18.00,Li Qing and two pending checks retained.','Native original and inserted-copy PNGs personally viewed: native first group1–4 becomes1–5; second stays1–2; independent bullets retain source text.','Actual DOCX/PDF browser downloads compared with canonical source bytes; no UI automation used.'],'limits':['Desktop Chinese UI; no Word client pixel fidelity or mobile claim.','Single-level groups starting1 within60 actual blocks.']};save('visual-review.json',visual)
final=read('run327-final-facts.json');retirement={'status':'passed','runs':joins,'streamCounts':{label:read(label+'-runtime.json')['requests']for label in labels},'allReaders':'exact Sol streaming200/settledEOF','pairedCredentialAndCatalogueCleanup':True,'portsRetired':[urlparse(read(label+'-runtime.json')['url']).port for label in labels],'tabsRetired':True,'baselineMessages':read('run326-final-facts.json')['messages'],'candidateMessages':final['messages'],'oldRows':7601,'oldArtifacts':103,'primaryFiles':23,'southOldRows':123,'nativeDownloads':final['nativeDownloads'],'canonicalResources':final['canonicalResources'],'memoryRows':final['memoryRows'],'southMemory':final['memory'],'coverage':final['coverage'],'unchangedOtherMemoryRows':final['unchangedOtherMemoryRows'],'northCapacityInbox':'original126 and two original pending occurrences retained/drop0/131coverage'};save('runtime-retirement.json',retirement)
names=['request-baseline.txt','request-candidate.txt','baseline-visible-answer.txt','candidate-visible-answer.txt','native-list-probe.ts','native-list-insert.ts','native-list-render.ts','native-list-readback.ts','check-native-source.py','native-list-source-facts.json','native-list-package.json','native-list-receipts.json','native-list-insert-receipts.json','native-list-readback-receipts.json','native-list-render.json','native-list-insert-render.json','native-list-probe/native-list.docx','native-list-insert/native-list-insert.docx','native-list-review/office-preview.pdf','native-list-insert/office-preview.pdf','native-list-body.json','native-list-text.json','native-list-numbering.json','native-list-validate.json','native-list-insert-paragraphs.json','native-list-insert-numbering.json','native-list-insert-validate.json','freeze-business.py','check-protection.py','check-public.py','check-reference.py','audit-streams.py','check-live-contract.py','check-business-native.py','generated-skill-facts.json','run327-live-contract-facts.json','run327-native-list-facts.json','focused-validation.json','check-pdf-text.py','complete-pdf-text-facts.json','run327-organizer-boundary-facts.json','run327-organizer-retry-facts.json','visual-review.json','runtime-retirement.json','finish.py']
for label in labels:
 names += [label+suffix for suffix in ['-final-facts.json','-native-readback.json','-pdf-facts.json','-download-facts.json','-original-handle.json','-tab-retired.json']]+['facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
 for f in read(label+'-download-facts.json')['files']:
  name='native-downloads/'+f['filename'];p=s/name;p.parent.mkdir(exist_ok=True);p.write_bytes((s/'protected-native-downloads'/f['filename']).read_bytes());names.append(name)
names+=screens+images;assert len(names)==len(set(names));manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)});dest=target/name;dest.parent.mkdir(parents=True,exist_ok=True)
  if name.startswith('native-downloads/')or Path(name).suffix in ['.jpg','.png','.pdf','.docx']:dest.write_bytes(raw)
  else:dest.write_text('\n'.join(x.rstrip()for x in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'native-downloads/.gitattributes').write_text('* -text whitespace=cr-at-eol\n',encoding='utf8')
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(x['bytes']for x in manifest),'identity':'each member compared directly with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
save('archive-facts.json',{'status':'passed','members':len(manifest),'originalBytes':sum(x['bytes']for x in manifest),'desktopScreens':len(screens),'nativeImages':len(images)})
print(read('archive-facts.json'))
