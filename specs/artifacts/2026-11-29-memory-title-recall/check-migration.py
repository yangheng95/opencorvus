from pathlib import Path
import json,sqlite3,urllib.request,urllib.parse
s=Path(__file__).parent;r=json.loads((s/'run209-runtime.json').read_text());b=json.loads((s/'business-north.json').read_text())
dbpath=Path(r['root'])/'runtime/data/opencorvus.db'
def connect(p):
 c=sqlite3.connect(p.as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;return c
db=connect(dbpath);assert db.execute('PRAGMA user_version').fetchone()[0]==15
old=json.loads((s/'original-memory-rows.json').read_text(encoding='utf8'))
def originals(c):
 for table,rows in old.items():
  for row in rows:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row,(table,row['id'])
originals(db)
backups=[p for p in(dbpath.parent/'migration-backups').glob('opencorvus.db.v14-to-v15.*.sqlite') if p.stat().st_mtime*1000>=r['startedAt']];assert len(backups)==1
backup=connect(backups[0]);assert backup.execute('PRAGMA user_version').fetchone()[0]==14;originals(backup)
fts=json.loads((s/'original-fts-rows.json').read_text(encoding='utf8'))
assert [dict(row) for row in backup.execute('SELECT rowid,* FROM memory_fts ORDER BY rowid')]==fts
assert [dict(row) for row in db.execute('SELECT rowid,content,chunk_id,project_id FROM memory_fts ORDER BY rowid')]==fts
queries={}
for query in ['类型状态结算工作簿已核验交付','工作簿 北仓','北仓类型状态结算.xlsx 交付 最终 PDF']:
 queries[query]={}
 for unit in ['chunk','file']:
  request=urllib.request.Request(r['url']+'panel/knowledge/memory/search?'+urllib.parse.urlencode({'directory':b['directory']}),data=json.dumps({'query':query,'resultUnit':unit,'limit':50}).encode(),headers={'Content-Type':'application/json'})
  with urllib.request.urlopen(request,timeout=30) as response:results=json.load(response)
  original=next(x for x in results if x['fileId']=='mem_g0VcIibyx00Z7o5Tp1F4')
  source=next(x for x in old['memory_chunk'] if x['file_id']==original['fileId']);assert original['content']==source['content']
  if query=='类型状态结算工作簿已核验交付' and unit=='file':assert original['excerpt']==query
  queries[query][unit]={'fileIds':[x['fileId'] for x in results],'original':original}
assert db.execute('PRAGMA integrity_check').fetchone()[0]==backup.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
result={'status':'passed','schema':15,'protectedOriginalMemory':{k:len(v) for k,v in old.items()},'indexedIdentitiesAndBodyTextPreserved':len(fts),'backup':{'from':14,'to':15,'count':1,'bytes':backups[0].stat().st_size,'originalMemoryAndFTS':'exact original'},'integrity':'both ok','formalQueries':queries}
(s/'migration-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k!='formalQueries'},ensure_ascii=False))
