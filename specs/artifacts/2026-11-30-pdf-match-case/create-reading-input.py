from pathlib import Path
import json,io
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
from reportlab.lib.colors import HexColor
from pypdf import PdfReader
s=Path(__file__).parent;n=json.loads((s/'business-north.json').read_text(encoding='utf8'));target=Path(n['directory'])/'case-sensitive-handoff-review.pdf'
out=io.BytesIO();c=canvas.Canvas(out,pagesize=A4,invariant=1);c.setTitle('Technical handoff - case review');w,h=A4
for page,labels in enumerate([['Error code','Log field','Draft label'],['CLI output','JSON property','Review label']],1):
 c.setFillColor(HexColor('#203351'));c.rect(0,h-12,w,12,fill=1,stroke=0)
 c.setFont('Helvetica-Bold',22);c.drawString(48,h-72,'Technical handoff')
 c.setFont('Helvetica',13);c.drawString(48,h-98,'Case review / controlled reading document')
 c.setFillColor(HexColor('#526178'));c.setFont('Helvetica',10)
 for y,text in [(h-131,'This document is a manual product-review input.'),(h-147,'The three symbols below are distinct literal identifiers.'),(h-163,'They do not establish production behavior or an error outcome.')]:c.drawString(48,y,text)
 for index,(label,token) in enumerate(zip(labels,['INPUT_ERROR','input_error','Input_Error'])):
  y=h-245-index*119;c.setFillColor(HexColor('#EEF2F7'));c.roundRect(48,y-48,w-96,84,7,fill=1,stroke=0)
  c.setFillColor(HexColor('#526178'));c.setFont('Helvetica',11);c.drawString(65,y+12,label)
  c.setFillColor(HexColor('#203351'));c.setFont('Courier-Bold',21);c.drawString(65,y-22,token)
 c.setFillColor(HexColor('#526178'));c.setFont('Helvetica',10);c.drawString(48,45,'Manual review input | 2026-11-30');c.drawRightString(w-48,45,f'{page} / 2');c.showPage()
c.save();raw=out.getvalue();reader=PdfReader(io.BytesIO(raw));texts=[p.extract_text() for p in reader.pages]
assert len(texts)==2
for text in texts:
 for token in ['INPUT_ERROR','input_error','Input_Error']:assert text.count(token)==1
with target.open('xb') as f:f.write(raw)
(s/target.name).write_bytes(raw)
stat=target.stat();facts={'status':'created_owned_manual_reading_input','path':str(target),'filename':target.name,'bytes':len(raw),'fileIdentity':stat.st_ino,'pages':2,'literalTokensPerPage':['INPUT_ERROR','input_error','Input_Error'],'expectedDefaultMatches':6,'expectedEachCaseMatches':2,'text':texts,'meaning':'controlled review input, not business facts'}
(s/'reading-input.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in facts.items() if k!='text'}))
