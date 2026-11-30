import fs from 'node:fs/promises'
import {getDocument} from 'file:///D:/myhexin-local/opencorvus/packages/overlay/node_modules/pdfjs-dist/legacy/build/pdf.mjs'
const bytes=await fs.readFile(new URL('./native-print-probe/body-only/office-preview.pdf',import.meta.url))
const pdf=await getDocument({data:new Uint8Array(bytes)}).promise
try{
 const content=await(await pdf.getPage(2)).getTextContent()
 console.log(JSON.stringify(content.items.filter(x=>['-2.50','8.00','0.00','12.50'].includes(x.str?.trim())).map(x=>({text:x.str,height:x.height,transform:x.transform}))))
}finally{await pdf.destroy()}
