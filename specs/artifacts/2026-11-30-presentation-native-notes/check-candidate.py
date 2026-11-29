from pathlib import Path
import json, sqlite3, urllib.request, urllib.parse

s = Path(__file__).parent
r = json.loads((s/'run307-runtime.json').read_text())
n = json.loads((s/'business-north.json').read_text())
sid = 'ses_hfVjKsYYPzBiP1RBfqf8'
q = urllib.parse.urlencode({'directory': n['directory']})
def get(route):
    with urllib.request.urlopen(r['url'] + route.lstrip('/'), timeout=30) as response:
        return response.read()
def save(name, value):
    (s/name).write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n', encoding='utf8')

m = json.loads(get('session/'+sid+'/message?'+q))
old = json.loads((s/'run306-messages-private.json').read_text())
assert m[:26] == old and len(m) == 46
assert m[-1]['info']['time']['completed']
save('run307-messages-private.json', m)
tools = [p for row in m[26:] for p in row['parts'] if p['type'] == 'tool']
assert all(p['state']['status'] == 'completed' for p in tools)
delivery = json.loads(next(p for p in tools if p['tool'] == 'work_artifact_deliver')['state']['output'])
save('run307-delivery.json', delivery)
art = json.loads(get('session/'+sid+'/interactive-artifact/'+delivery['artifactID']+'?'+q))
save('run307-artifact-private.json', art)
notes = delivery['notes']
assert [len(t) for t in notes] == [178, 182, 176, 187]
assert [slide['notes'] for slide in art['payload']['slides']] == notes
expected = json.loads((s/'run307-author-plan-2-private.json').read_text())
assert [slide['notes'] for slide in expected['slides']] == notes
for p in tools:
    if p['tool'] == 'work_artifact_validate':
        checked = json.loads(p['state']['output'])
        assert checked['notes'] == notes and checked['validation']['data']['count'] == 0 and checked['issues']['data']['count'] == 0
assert delivery['source']['size'] == 24509
resources = [delivery['source'], *delivery['renders']]
assert len(resources) == 5
for i, ref in enumerate(resources):
    raw = get(ref['url'])
    assert len(raw) == ref['size']
    (s/('run307-final-source.pptx' if i == 0 else 'run307-final-slide-'+str(i)+'.png')).write_bytes(raw)
downloads = []
for filename in ['北仓接手讲解稿.pptx', '北仓接手讲解稿｜含原件讲者备注.md']:
    p = Path.home()/'Downloads'/filename
    raw = p.read_bytes()
    if p.suffix == '.pptx':
        assert raw == (s/'run307-final-source.pptx').read_bytes()
    else:
        text = raw.decode('utf-8-sig')
        assert [text.count(note) for note in notes] == [1, 1, 1, 1]
        assert [text.index(note) for note in notes] == sorted(text.index(note) for note in notes)
        (s/'run307-downloaded-notes.md').write_bytes(raw)
    downloads.append({'path': str(p), 'filename': filename, 'bytes': len(raw)})
save('run307-new-native-downloads.json', downloads)
for ref in json.loads((s/'accepted-canonical-resources.json').read_text()):
    assert get(ref['reference']['url']) == (s/'protected-canonical-resources'/ref['saved']).read_bytes()
for ref in json.loads((s/'accepted-native-downloads.json').read_text()):
    assert Path(ref['path']).read_bytes() == (s/'protected-native-downloads'/ref['filename']).read_bytes()
for oldsid, fn in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'), ('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json')]:
    assert json.loads(get('session/'+oldsid+'/message?'+q)) == json.loads((s/fn).read_text())
oldart = json.loads(get('session/'+sid+'/interactive-artifact/art_g0VcOmX2400ZnIcv9LWQ?'+q))
baseline = json.loads((s/'run301-artifact-private.json').read_text())
assert oldart['payload'] == baseline['payload'] and oldart['downloads'] == baseline['downloads']

mem = json.loads(get('experimental/project-memory?'+q))
assert (mem['revision'],mem['tokenCount'],mem['status'],mem['pendingCount'],mem['droppedPendingCount']) == (120,9957,'capacity_reached',2,0)
assert mem['notice']['acknowledged'] is False
save('run307-memory-private.json',mem)
c = sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True)
c.row_factory = sqlite3.Row
before = json.loads((s/'run306-current-memory-rows-private.json').read_text())
after = {table:[dict(row) for row in c.execute('SELECT * FROM '+table+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],'prj_he6efZFwavshsL4BEGOG'))] for table in before}
save('run307-current-memory-rows-private.json',after)
changes = []
same = 0
added = {}
for table, rows in before.items():
    for row in rows:
        now = next(x for x in after[table] if x['id'] == row['id'])
        if now == row:
            same += 1
        else:
            changes.append({'table':table,'id':row['id'],'fields':[key for key in row if row[key] != now[key]]})
    added[table] = [row for row in after[table] if row['id'] not in {x['id'] for x in rows}]
assert same == 30 and len(changes) == 2
assert {row['id'] for row in changes} == {'mem_hZHzrD4GgaH44pwbhxK8','mck_hcb3PJs66SrLyAgzCiwS'}
docid = 'mck_hcb3PJs66SrLyAgzCiwS'
b = json.loads(next(row for row in before['memory_chunk'] if row['id']==docid)['content'])
a = json.loads(next(row for row in after['memory_chunk'] if row['id']==docid)['content'])
assert a['markdown'] == b['markdown'] and a['recentCoveredOccurrenceIDs'] == b['recentCoveredOccurrenceIDs'] and a['revision'] == b['revision'] == 120
assert a.get('organizerLease') is None
assert [len(added[table]) for table in ['memory_file','memory_chunk']] == [1,1]
file = added['memory_file'][0]
chunk = added['memory_chunk'][0]
entry = json.loads(chunk['content'])
assert file['key'] == 'message:'+m[26]['info']['id'] and file['kind']=='user_message' and file['source']=='user'
assert chunk['file_id']==file['id'] and entry['occurrenceID']==m[26]['info']['id'] and entry['text']==(s/'request-candidate.txt').read_text() and entry['projectID']==n['projectID'] and entry['sessionID']==sid
facts = {'status':'passed_actual_delivery_downloads_and_protection','messages':46,'oldPrefix':'26 complete objects exact','tools':[{'name':p['tool'],'state':p['state']['status']} for p in tools], 'artifactID':delivery['artifactID'],'source':delivery['source'],'renders':delivery['renders'],'noteLengths':[len(t) for t in notes],'sourceNotes':'author/inspect/validate/deliver/public payload and downloaded Markdown agree; independent native read still required','nativeDownloads':downloads,'oldNativeDownloads':18,'oldCanonicalResources':13,'oldOfficeMessages':53,'oldNorthMessages':113,'memory':{key:mem[key] for key in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'oldMemoryRowsExact':same,'expectedMainDocumentChanges':changes,'currentMemoryRows':sum(map(len,after.values())),'coverage':'123 exact original IDs; original pending and new natural input retained, no organizer lease','newUserMessageID':m[26]['info']['id']}
save('run307-candidate-facts.json',facts)
print(json.dumps({key:value for key,value in facts.items() if key not in ['tools','renders','nativeDownloads','expectedMainDocumentChanges']},ensure_ascii=False))
