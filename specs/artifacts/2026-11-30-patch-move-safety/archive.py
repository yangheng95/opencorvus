from pathlib import Path
import json,zipfile
s=Path(__file__).parent;r=Path('D:/myhexin-local/opencorvus');a=r/'specs/artifacts/2026-11-30-patch-move-safety'
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
names=['repro.test.ts','baseline-native-outcomes.json','rename-project.json','run332-task-facts.json','recorded-move-facts.json','focused-validation.json','visual-review.json','runtime-retirement.json','batch-protection.json','check-batch.py','verify-messages.ts','post-push-message-reader.json','archive.py','run332-prompt.txt','run333-normal-prompt.txt','run333-conflict-prompt.txt']
for label in ['run332','run333']:
 names += [label+'-'+suffix for suffix in ['runtime.json','process.json','original-handle.json','tab-retired.json','ui-frozen-facts.json','code-frozen-facts.json']]
 names += [prefix+label+'.json'for prefix in ['facts-','public-facts-','reference-facts-','stream-facts-']]
names += [x['file']for x in read('visual-review.json')['selectedScreens']]
names += [x.name for x in s.glob('input-*')if x.is_file()]
for folder in ['run332-project-after','run333-project-after']:
 names += [x.relative_to(s).as_posix()for x in (s/folder).rglob('*')if x.is_file()]
assert len(names)==len(set(names))
members=[]
with zipfile.ZipFile(a/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as z:
 for name in names:
  raw=(s/name).read_bytes();z.writestr(name,raw);members.append({'name':name,'bytes':len(raw)})
  if name.startswith(('input-','run332-project-after/','run333-project-after/')):continue
  p=a/name;p.parent.mkdir(parents=True,exist_ok=True)
  if name.endswith('.jpg'):p.write_bytes(raw)
  else:p.write_text('\n'.join(line.rstrip()for line in raw.decode('utf-8-sig').replace('\r\n','\n').splitlines()).rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(a/'raw-evidence.zip')as z:
 assert set(z.namelist())==set(names)
 for m in members:assert z.read(m['name'])==(s/m['name']).read_bytes()
manifest={'members':members,'bytes':sum(m['bytes']for m in members),'identity':'each immutable raw archive member byte-compared to its original scratch source; private messages, memory bodies, database and credentials excluded'}
(a/'raw-evidence-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
(s/'archive-facts.json').write_text(json.dumps({'status':'passed','members':len(members),'originalBytes':manifest['bytes'],'selectedDesktopScreens':5},indent=2)+'\n',encoding='utf8')
(a/'README.md').write_text('''# 补丁移动目标完整性证据

- 问题：生产补丁工具在Windows大小写移动时写入后删除同一文件，真实Sol任务收到ENOENT并读到原/目标均缺失；独立已存在目标会被覆盖。原失败和模型随后恢复分别保留。
- 修复：Add/Move共用当前执行域新目标预检，Move实际wx独占创建后才删除源；已有目标（含大小写别名）明确EEXIST。普通中文空格子目录移动成功，真实before/after与文件原字节逐项对应，真实两次冲突均保留原文。
- 检查：23个非UI正向用例69断言、核心类型与当前文档检查通过。Linux Capsule worker 0pass/2skip，缺指定WSL Node环境；不宣称该端到端通过。UI未改，真实开发/ui使用上批正常构建产物，没有UI自动化。
- 本人实页复核：五张精选桌面图覆盖基线失败、当前目标、重命名前后完整版本路径和状态、两项真实冲突完整诊断。完整版本修改后图早于查找框文字稳定，不以此证明查找结果。
- 40条准确openai/gpt-6.1-sol请求均streaming/200/EOF，原两个服务实际0，成对auth/models副本及自有页退休。原23文件/7601行/103作品、Task23行59字节CSV、19历史消息快照、72资源/46下载/三个参考PDF、旧38记忆行精确；新隔离项目36消息/五文件/两自然记忆行独立冻结。

raw-evidence.zip保留原始字节，manifest逐成员记录真实对象和大小；每成员直接与scratch原件比较。输入和项目文件只在ZIP内，避免项目.gitattributes改变归档源。完整私有消息、记忆正文、数据库和凭据均不入仓。JSON/脚本的独立可读副本归一行尾；ZIP保留原始字节。

本批不宣称原生case-only补丁重命名、网络文件系统独占保证、多文件原子事务、英文/移动端/安装包或Linux Capsule实跑。
''',encoding='utf8',newline='\n')
print(json.dumps(json.loads((s/'archive-facts.json').read_text())))
