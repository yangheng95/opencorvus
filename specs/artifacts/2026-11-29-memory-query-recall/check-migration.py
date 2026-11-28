from pathlib import Path
import json,sqlite3,urllib.request,urllib.parse
s=Path(__file__).parent;r=json.loads((s/'run206-runtime.json').read_text(encoding='utf8'))
dbpath=Path(r['root'])/'runtime/data/opencorvus.db'
def connect(p):
 c=sqlite3.connect(p.as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;return c
db=connect(dbpath);assert db.execute('PRAGMA user_version').fetchone()[0]==14
old=json.loads((s/'original-memory-rows.json').read_text(encoding='utf8'));counts={}
for table,rows in old.items():
 for row in rows:assert dict(db.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row,(table,row['id'])
 counts[table]=len(rows)
backups=[p for p in(dbpath.parent/'migration-backups').glob('opencorvus.db.v13-to-v14.*.sqlite') if p.stat().st_mtime*1000>=r['startedAt']]
assert len(backups)==1
backup=connect(backups[0]);assert backup.execute('PRAGMA user_version').fetchone()[0]==13
for table,rows in old.items():
 for row in rows:assert dict(backup.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row,(table,row['id'])
fts=json.loads((s/'original-fts-rows.json').read_text(encoding='utf8'))
assert [dict(x) for x in backup.execute('SELECT rowid,* FROM memory_fts ORDER BY rowid')]==fts
actual=[dict(x) for x in db.execute('SELECT rowid,* FROM memory_fts ORDER BY rowid')]
assert [{k:v for k,v in x.items() if k!='content'} for x in actual]==[{k:v for k,v in x.items() if k!='content'} for x in fts]
assert db.execute('PRAGMA integrity_check').fetchone()[0]==backup.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
directory=json.loads((s/'business-north.json').read_text(encoding='utf8'))['directory']
def request(route,body=None):
 url=r['url']+route+'?'+urllib.parse.urlencode({'directory':directory})
 req=urllib.request.Request(url,data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'})
 with urllib.request.urlopen(req,timeout=30) as response:assert response.status==200;return json.load(response)
target='mem_g0VcIibyx00Z7o5Tp1F4';original=json.loads((s/'original-search-facts.json').read_text(encoding='utf8'))['indexRow']['content']
public=request('panel/knowledge/memory/'+target);assert public['content']==original and public['file']['id']==target
observations=[]
for query in ['北仓类型状态结算.xlsx 交付 最终 PDF','北仓类型状态结算.xlsx','交付','最终','结算']:
 for unit in ['chunk','file']:
  result=request('panel/knowledge/memory/search',{'query':query,'limit':20,'resultUnit':unit})
  matched=[x for x in result if x['fileId']==target];assert matched and all(x['content']==original for x in matched),(query,unit)
  observations.append({'query':query,'unit':unit,'target':matched[0],'resultCount':len(result)})
result={'status':'passed','fromVersion':13,'toVersion':14,'actualAutomaticBackup':str(backups[0]),'backupBytes':backups[0].stat().st_size,'originalMemoryRows':counts,'oldIndexRows':len(fts),'indexIdentitiesAndEligibility':'exact original rowid/chunk/project set','originalContent':'all prior memory rows and full published original passed before new user model task','databaseIntegrity':'ok','backupIntegrity':'ok','publicQueryObservations':observations}
(s/'migration-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps({k:v for k,v in result.items() if k!='publicQueryObservations'},ensure_ascii=False))
