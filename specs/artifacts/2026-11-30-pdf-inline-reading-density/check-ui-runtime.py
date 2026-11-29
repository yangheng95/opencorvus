from pathlib import Path
import sys,json,sqlite3,urllib.request,urllib.parse,re
s=Path(r'C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-pdf-inline-reading-density');label=sys.argv[1]if len(sys.argv)>1 else 'run299';r=json.loads((s/(label+'-runtime.json')).read_text());assert r['state']=='ready';n=json.loads((s/'business-north.json').read_text());c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
rows=json.loads((s/'original-memory-rows-private.json').read_text());count=0
for table,old in rows.items():
 for v in old:
  actual=c.execute('SELECT * FROM '+table+' WHERE id=?',(v['id'],)).fetchone();assert dict(actual)==v,(table,v['id']);count+=1
with urllib.request.urlopen(r['url']+'experimental/project-memory?'+urllib.parse.urlencode({'directory':n['directory']}))as q:memory=json.load(q)
assert memory['status']=='capacity_reached'and memory['revision']==117 and memory['pendingCount']==1 and memory['tokenCount']==9937
with urllib.request.urlopen(r['uiURL'])as q:html=q.read().decode()
asset=next(x for x in re.findall(r'(?:src|href)="([^"]+)"',html)if '/main-'in x and x.endswith('.js'));url=urllib.parse.urljoin(r['uiURL'],asset)
with urllib.request.urlopen(url)as q:raw=q.read()
filename=Path(urllib.parse.urlparse(url).path).name;assert raw==(Path('D:/myhexin-local/opencorvus/packages/overlay/dist-vite/assets')/filename).read_bytes()
f={'status':'passed','protectedMemoryRows':count,'memory':{k:memory[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'notice':memory['notice'],'servedUI':{'filename':filename,'bytes':len(raw),'identity':'exact Node build bytes'},'preflight':r['preflight']};(s/(label+'-before-ui-facts.json')).write_text(json.dumps(f,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in f.items()if k not in ['notice','preflight']},ensure_ascii=False))
