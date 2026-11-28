from pathlib import Path
import json,urllib.request,urllib.parse
s=Path(__file__).parent;r=json.loads((s/'run176-runtime.json').read_text());results=[]
for prefix in ['live','candidate','final']:
 task=json.loads((s/(prefix+'-task.json')).read_text(encoding='utf8'));query='?'+urllib.parse.urlencode({'directory':task['directory']})
 def get(route,binary=False):
  with urllib.request.urlopen(r['url']+route.lstrip('/')+query,timeout=30) as response:return response.read() if binary else json.load(response)
 assert get('session/'+task['sessionID']+'/message')==json.loads((s/(prefix+'-messages.json')).read_text(encoding='utf8'))
 art=json.loads((s/(prefix+'-artifact.json')).read_text(encoding='utf8'));assert get('session/'+task['sessionID']+'/interactive-artifact/'+art['id'])==art
 facts=json.loads((s/(prefix+'-delivery-facts.json')).read_text(encoding='utf8'));assert get(facts['source']['url'],True)==(s/facts['source']['filename']).read_bytes();results.append({'round':prefix,'sessionID':task['sessionID'],'messages':'exact snapshot','publicArtifact':'exact snapshot','sourceBytes':facts['source']['size']})
raw=(Path('C:/Users/hengu/Downloads')/'北仓结算复核单.pptx').read_bytes();assert raw==(s/'北仓结算复核单.pptx').read_bytes();(s/'final-browser-downloaded.pptx').write_bytes(raw);(s/'final-browser-download.json').write_text(json.dumps({'status':'passed','trigger':'actual native desktop download menu PowerPoint item','bytes':len(raw),'canonicalSource':'byte for byte equal'},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
(s/'round-retention.json').write_text(json.dumps({'status':'passed','rounds':results},ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','rounds':results,'actualDownloadedBytes':len(raw)},ensure_ascii=False))
