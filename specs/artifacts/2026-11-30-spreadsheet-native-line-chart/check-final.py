from pathlib import Path
import json,csv,io,decimal,sqlite3,urllib.request,urllib.parse,zipfile,xml.etree.ElementTree as ET
s=Path(__file__).parent
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def save(n,x):(s/n).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run321-runtime.json');n=read('business-north.json');b=read('business-south.json');sid='ses_h948RauktNftkTwzBRQx'
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=60)as f:return f.read()
def messages(session,business):return json.loads(get('session/'+session+'/message?'+urllib.parse.urlencode({'directory':business['directory']})))
def artifact(session,aid,business):return json.loads(get('session/'+session+'/interactive-artifact/'+aid+'?'+urllib.parse.urlencode({'directory':business['directory']})))
m=messages(sid,b);assert m[:39]==read('run320-frozen-messages-private.json') and m[-1]['info']['time']['completed']
assert next(p['text']for p in m[39]['parts']if p['type']=='text')==(s/'request-candidate.txt').read_text(encoding='utf8')
for row in m[39:]:
 if row['info']['role']=='assistant':assert(row['info']['providerID'],row['info']['modelID'])==('openai','gpt-6.1-sol')
tools=[p for row in m[39:]for p in row['parts']if p['type']=='tool'];assert all(p['state']['status']=='completed'for p in tools)
save('run321-frozen-messages-private.json',m)
answer='\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text');(s/'candidate-visible-answer.txt').write_text(answer+'\n',encoding='utf8')
delivery=read('run321-delivery-private.json');art=artifact(sid,delivery['artifactID'],b);save('run321-artifact-private.json',art)
assert artifact(sid,read('run320-delivery-private.json')['artifactID'],b)==read('run320-artifact-private.json')
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','run310-frozen-messages-private.json'),('ses_h90mwdhNeXWt3obS4kV1','run311-frozen-messages-private.json'),('ses_hAdmxzt6NmsH3P88uCE2','run313-frozen-messages-private.json'),('ses_hn4KweBTVwqDIHFwXiwO','run317-frozen-messages-private.json')]:assert messages(oldsid,n)==read(name)
assert messages(b['sessionID'],b)==read('original-south-conversation-private.json')
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPVMsZ00uy9O05z5A','run310-artifact-private.json')]:
 old=read(name);actual=artifact(oldsid,aid,n);assert actual['payload']==old['payload'] and actual['downloads']==old['downloads']
for aid in ['art_g0VcPj5ID0073qrOF1Df','art_g0VcPj7QF00jezDsWudR']:assert artifact('ses_hAdmxzt6NmsH3P88uCE2',aid,n)==read(aid+'-private.json')
assert artifact('ses_hn4KweBTVwqDIHFwXiwO','art_g0VcPqnrS00OQoUaasE0',n)==read('run315-artifact-private.json')
for label in ['run318','run319']:
 old=read(label+'-delivery-private.json');assert artifact(sid,old['artifactID'],b)==read(label+'-artifact-private.json')
resources=read('accepted-canonical-resources-final.json')
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in read('accepted-native-downloads.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
download=read('run321-download-facts.json');assert len(download['files'])==2
for f in download['files']:
 ref=next(x for x in [delivery['source'],delivery['preview']]if x['filename']==f['filename']);assert Path(f['path']).read_bytes()==get(ref['url'])==(s/'protected-native-downloads'/f['filename']).read_bytes()
save('accepted-native-downloads-final.json',read('accepted-native-downloads.json')+download['files'])
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert(Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for p in(s/'preserved-code').iterdir():assert p.read_bytes()==(Path(n['directory'])/'reconciliation_tool'/p.name).read_bytes()
def fields(x):
 if isinstance(x,dict):
  if 'chart_type'in x.get('properties',{}):yield x['properties']['chart_type']
  for v in x.values():yield from fields(v)
 elif isinstance(x,list):
  for v in x:yield from fields(v)
schema=[]
for x in read('run321-chart-schema-facts.json'):
 kinds=list(fields(x['chartSchema']));assert len(kinds)==1 and kinds[0]['enum']==['column','line'];schema.append({'requestIndex':x['requestIndex'],'model':x['model'],'streaming':x['streaming'],'chartTypes':kinds})
assert schema;save('candidate-chart-types.json',schema)
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for t,entries in read('original-south-rows-private.json').items():
 for old in entries:assert dict(c.execute('SELECT * FROM '+t+' WHERE id=?',(old['id'],)).fetchone())==old
before=read('run320-current-memory-rows-private.json');after=read('run321-current-memory-rows-private.json');chunk=lambda x:json.loads(next(v for v in x['memory_chunk']if v['id']=='mck_h6Ot7WrVmrs0RBedFuPc')['content']);assert chunk(after)['recentCoveredOccurrenceIDs']==chunk(before)['recentCoveredOccurrenceIDs']+[m[39]['info']['id']]
facts=read('run321-candidate-facts.json');assert facts['status']=='passed_native_line_candidate_data'and facts['nativeChartType']=='line'and facts['nativeChartParts']==1 and facts['records']==4 and facts['netAmount']=='18.00'
facts.update({'status':'passed','artifactID':delivery['artifactID'],'baselinePrefixExact':39,'oldFullMessages':[53,113,46,34,4,22,10],'oldSelectedSouthMessages':4,'oldSouthRows':123,'oldSouthWorkbooks':2,'oldSouthCurrentMessages':26,'nativeDownloads':30,'memoryRows':34,'coverage':len(chunk(after)['recentCoveredOccurrenceIDs']),'actualChartSchemaRequests':len(schema),'canonicalResources':len(resources),'retainedOutputs':13,'referencePDFs':3,'visualReview':'Separately recorded actual desktop four-page preview, native line with negative/zero/positive values, notes and source/PDF downloads'});save('run321-final-facts.json',facts);print(json.dumps({k:v for k,v in facts.items()if k not in ['source','preview','renders','originalRows','chronologicalRows','formulaReview']},ensure_ascii=False))
