from pathlib import Path
import json,re,sqlite3,subprocess,urllib.request,urllib.parse
s=Path(__file__).parent;o=s.parent/'opencorvus-iteration-20261130-code-review-workflow';previous=s.parent/'opencorvus-iteration-20261130-patch-move-safety'
def read(base,n):return json.loads((base/n).read_text(encoding='utf8'))
r=read(o,'run334-runtime.json');project=read(s,'source-project.json');page=read(s,'run334-page.json');m=read(s,'run334-messages-private.json')
def messages(sid,directory):
 with urllib.request.urlopen(r['url']+'session/'+sid+'/message?'+urllib.parse.urlencode({'directory':directory}),timeout=60)as response:return json.load(response)
assert messages(page['sessionID'],project['directory'])==m and 'completed'in m[-1]['info']['time']
rename=read(previous,'rename-project.json');assert messages('ses_hLtNkFW5zhywp3n9RWoh',rename['directory'])==read(previous,'run333-messages-private.json')
tools=[p for msg in m for p in msg['parts']if p['type']=='tool'];patches=[p for p in tools if p['tool']=='apply_patch'];assert [p['state']['status']for p in patches]==['error','completed']
assert patches[0]['state']['failure']['name']=='FileWriteConflictError'
assert patches[0]['state']['failure']['data']['canonical_error_metadata']['path']==str(Path(project['directory'])/'交接.txt')
config_read=next(p for p in tools if p['tool']=='read' and 'opencorvus.jsonc'in str(p['state']['input']))
body=config_read['state']['output'].split('<content>',1)[1].split('</content>',1)[0]
config_lines=re.findall(r'^\d+: (.*)$',body,re.M);assert len(config_lines)==65
recorded_config=('\n'.join(config_lines)+'\n').encode()
actual_config=(Path(project['directory'])/'.opencorvus/opencorvus.jsonc').read_bytes()
assert recorded_config.splitlines()==actual_config.splitlines()
initial_git=next(p for p in tools if p['tool']=='bash')['state']['output'].split('<bash_metadata>',1)[0]
initial_stdout=json.loads(initial_git)['stdout']
config_diff=subprocess.check_output(['git','diff','--','.opencorvus/opencorvus.jsonc'],cwd=project['directory']).decode()
assert config_diff.startswith('diff --git ') and config_diff in initial_stdout
assert json.loads(actual_config)['formatter']==read(s,'project-formatter-config.json')['formatter']
(s/'configuration-first-real-read-text.txt').write_bytes(recorded_config)
(s/'configuration-at-final-freeze.json').write_bytes(actual_config)
assert (Path(project['directory'])/'README.md').read_bytes()==(s/'input-README.md').read_bytes()
assert (Path(project['directory'])/'阶段.txt').read_bytes()=='阶段：完成\n'.encode()
actor=read(s,'collaborator-done.json');actual=(Path(project['directory'])/'交接.txt').read_bytes()
assert (s/'collaborator-source-before.txt').read_bytes()==(s/'input-交接.txt').read_bytes()
assert (s/'collaborator-source-after.txt').read_bytes()==(s/'input-交接.txt').read_bytes()+project['note'].encode()
assert actual==(s/'collaborator-source-after.txt').read_bytes().replace('待复核'.encode(),'已复核'.encode())
comparison=patches[1]['state']['metadata']['files'][0]
assert comparison['before'].encode()==(s/'collaborator-source-after.txt').read_bytes() and comparison['after'].encode()==actual
assert actor['stage']['content']=='阶段：完成\n'
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=project['directory'],text=True).strip()==project['baselineCommit']
assert subprocess.check_output(['git','diff','--cached','--name-only'],cwd=project['directory'])==b''
files=[]
for f in [*project['inputFiles'],'.opencorvus/opencorvus.jsonc','.gitattributes','.gitignore']:
 source=Path(project['directory'])/f;dest=s/'source-project-after'/f;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(source.read_bytes());files.append({'path':f,'bytes':source.stat().st_size})
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
memory={t:[dict(x)for x in c.execute('SELECT * FROM '+t+' WHERE project_id=?',(page['projectID'],))]for t in ['memory_file','memory_chunk']}
(s/'source-memory-private.json').write_text(json.dumps(memory,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
facts={'status':'passed','sessionID':page['sessionID'],'projectID':page['projectID'],'messages':len(m),'completedTools':sum(p['state']['status']=='completed'for p in tools),'failedTools':sum(p['state']['status']=='error'for p in tools),'patches':[{'id':p['id'],'input':p['state']['input'],'status':p['state']['status'],'failure':p['state'].get('failure'),'files':p['state'].get('metadata',{}).get('files',[])}for p in patches],'files':files,'collaborator':{'pid':actor['pid'],'formatterPID':actor['stage']['formatterPID'],'beforeBytes':actor['beforeBytes'],'afterBytes':actor['afterBytes']},'comparison':{'beforeBytes':len(comparison['before'].encode()),'afterBytes':len(actual),'additions':comparison['additions'],'deletions':comparison['deletions']},'configuration':{'identity':'all 65 actual read lines and full pre-task Git configuration diff exact; original formatter subtree exact; terminal profiles bootstrapped before task','actualFinalBytes':len(actual_config),'readTextBytes':len(recorded_config),'lineEndings':'actual config CRLF, Read tool normalizes displayed lines; no initial raw-byte identity claim'},'git':project['baselineCommit'],'memoryRows':{k:len(v)for k,v in memory.items()},'reviewScope':'successful Tool history contains repaired source; first partially committed section separately verified through real read/actor/actual disk, not synthesized into history'}
(s/'source-task-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in facts.items()if k not in ['patches','files']},ensure_ascii=False))
