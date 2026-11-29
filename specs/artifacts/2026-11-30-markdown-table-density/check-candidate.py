from pathlib import Path
import sys,json,sqlite3,urllib.request,urllib.parse
s=Path(__file__).parent;label=sys.argv[1]if len(sys.argv)>1 else 'run304';r=json.loads((s/(label+'-runtime.json')).read_text());n=json.loads((s/'business-north.json').read_text());q=urllib.parse.urlencode({'directory':n['directory']})
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=30)as response:return response.read(),dict(response.headers),response.status
sessions=[('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json',53),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json',113),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json',23)];facts=[]
for sid,filename,count in sessions:
 actual=json.loads(get('session/'+sid+'/message?'+q)[0]);expected=json.loads((s/filename).read_text());assert actual==expected and len(actual)==count;facts.append({'sessionID':sid,'messages':count,'identity':'exact all original natural message objects'})
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;old=json.loads((s/'original-memory-rows-private.json').read_text());counts={}
for table,rows in old.items():
 for row in rows:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
 counts[table]=len(rows)
memory=json.loads(get('experimental/project-memory?'+q)[0]);before=json.loads((s/(label+'-before-ui-facts.json')).read_text());assert {k:memory[k]for k in before['memory']}==before['memory']and memory.get('notice')==before['notice']
canonical=[]
for e in json.loads((s/'accepted-canonical-resources.json').read_text()):
 ref=e['reference'];raw,_,status=get(ref['url']);assert raw==(s/'protected-canonical-resources'/e['saved']).read_bytes();canonical.append({'reference':ref,'httpStatus':status,'bytes':len(raw),'identity':'exact original bytes'})
outputs=json.loads((s/'retained-output-files.json').read_text());native=json.loads((s/'accepted-native-downloads.json').read_text());assert len(outputs['files'])==5 and len(native)==18
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
refs=[]
for f in json.loads((s/'protected-reference-pdfs.json').read_text()):
 assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes();refs.append({'filename':f['filename'],'bytes':f['bytes']})
artifact=json.loads(get('session/ses_hfVjKsYYPzBiP1RBfqf8/interactive-artifact/art_g0VcOmX2400ZnIcv9LWQ?'+q)[0]);original=json.loads((s/'run301-artifact-private.json').read_text());assert artifact['payload']==original['payload'] and artifact['downloads']==original['downloads']
f={'status':'passed','messages':facts,'protectedMemoryRows':counts,'memory':before['memory'],'canonicalResources':canonical,'projectDeliverables':5,'nativeDownloads':18,'referencePDFs':refs,'newBusinessMessages':0,'servedUI':before['servedUI']};(s/(label+'-data-acceptance.json')).write_text(json.dumps(f,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in f.items()if k not in ['canonicalResources','messages']},ensure_ascii=False))
