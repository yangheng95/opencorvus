from pathlib import Path
import json,re,socket,urllib.parse,urllib.request
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');runs=[]
for label in ['run279','run281']:
 r=json.loads((s/(label+'-runtime.json')).read_text());audit=json.loads(Path(r['auditPath']).read_text());rows=[]
 for i,q in enumerate(audit):
  reader=q['response_reader'];assert q['model']=='gpt-6.1-sol' and q['streaming'] is True
  if reader['state']=='fetch_failed':assert label=='run279' and i==3 and q.get('status') is None
  else:assert q['status']==200 and reader['state']=='settled' and reader['terminal']['kind']=='eof'
  rows.append({'index':i,'model':q['model'],'streaming':q['streaming'],'httpStatus':q.get('status'),'reader':reader['state'],'terminal':reader.get('terminal')})
 facts={'label':label,'state':r['state'],'exitCode':r.get('exitCode'),'preflight':r['preflight'],'requests':len(rows),'streams':rows,'providerDrain':r.get('providerDrain'),'credentialCleanup':r.get('credentialCleanup')}
 (s/('stream-facts-'+label+'.json')).write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');runs.append({'label':label,'state':r['state'],'requests':len(rows),'readerStates':[q['reader'] for q in rows]})
r=json.loads((s/'run281-runtime.json').read_text())
if r['state']=='exited':
 assert r['exitCode']==0 and r['credentialCleanup']=='passed' and r['providerDrain']['failures']==[]
 print(json.dumps({'streams':runs,'candidateFinalExit':0},ensure_ascii=False));raise SystemExit(0)
with urllib.request.urlopen(r['uiURL'],timeout=15) as response:html=response.read().decode()
asset=re.search(r'src="([^\"]*assets/main-[^\"]+\.js)"',html).group(1);url=urllib.parse.urljoin(r['uiURL'],asset)
with urllib.request.urlopen(url,timeout=30) as response:loaded=response.read()
built=(repo/'packages/overlay/dist-vite/assets'/Path(asset).name).read_bytes();assert loaded==built
(s/'served-ui-facts.json').write_text(json.dumps({'status':'passed','asset':Path(asset).name,'bytes':len(loaded),'loadedBytes':'exact existing built output; no UI source changes'},indent=2)+'\n')
print(json.dumps({'streams':runs,'asset':Path(asset).name,'bytes':len(loaded)},ensure_ascii=False))
