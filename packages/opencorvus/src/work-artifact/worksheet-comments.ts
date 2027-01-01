import path from "node:path"
import { parser as xmlParser } from "sax"
import z from "zod"

export const WorksheetComment = z.object({ address: z.string(), author: z.string(), text: z.string() })
type WorksheetComment = z.infer<typeof WorksheetComment>

const commentPart = /^xl\/(?:comments|comments\/comment)[1-9][0-9]*\.xml$/
const drawingPart = /^xl\/drawings\/(?:vmlDrawing|commentsDrawing)[1-9][0-9]*\.vml$/
const sheetRels = /^xl\/worksheets\/_rels\/(sheet[1-9][0-9]*\.xml)\.rels$/

export function isWorksheetCommentPart(name: string) {
  return commentPart.test(name) || drawingPart.test(name)
}

// A VML sheet drawing can also carry Excel controls. Accept only the passive
// drawing vocabulary for cell notes. The note text comes from the comments part.
const drawingElements = new Map([
  ["", new Set(["xml", "div", "font", "b", "i", "u", "s", "br", "span"])],
  ["urn:schemas-microsoft-com:office:office", new Set(["shapelayout", "idmap", "lock"])],
  ["urn:schemas-microsoft-com:vml", new Set(["shapetype", "shape", "stroke", "fill", "shadow", "path", "textbox"])],
  ["urn:schemas-microsoft-com:office:excel", new Set([
    "ClientData", "MoveWithCells", "SizeWithCells", "Anchor", "AutoFill", "Row", "Column", "Visible",
    "AutoSize", "Locked", "LockText", "TextHAlign", "TextVAlign", "PrintObject",
  ])],
])

function inspectNoteDrawing(text: string) {
  const xml = xmlParser(true, { xmlns: true, position: false })
  let hasNote: boolean | undefined
  let count = 0
  const error = () => new Error("Office worksheet drawing must contain only cell notes")
  xml.onopentag = tag => {
    if (!("uri" in tag) || !drawingElements.get(tag.uri)?.has(tag.local)) throw error()
    if (Object.values(tag.attributes).some(attr => ["href", "src", "relid"].includes(attr.local))) throw error()
    if (tag.local === "shape") {
      if (hasNote !== undefined) throw error()
      hasNote = false
    }
    if (tag.local === "ClientData") {
      if (hasNote !== false || tag.attributes.ObjectType?.value !== "Note") throw error()
      hasNote = true
    }
  }
  xml.onclosetag = name => {
    if (name.split(":").at(-1) !== "shape") return
    if (!hasNote) throw error()
    count++
    hasNote = undefined
  }
  xml.write(text).close()
  if (!count) throw error()
  return count
}

function readComments(text: string) {
  const xml = xmlParser(true, { xmlns: true, position: false })
  const authors: string[] = []
  const comments: WorksheetComment[] = []
  const stack: string[] = []
  let value = ""
  xml.onopentag = tag => {
    const sheet = "uri" in tag && (
      tag.uri === "http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
      tag.uri === "http://purl.oclc.org/ooxml/spreadsheetml/main"
    )
    stack.push(sheet ? tag.local : "")
    if (!sheet) return
    if (tag.local === "author" || tag.local === "t") value = ""
    if (tag.local === "comment" && stack.join("/") === "comments/commentList/comment") {
      const address = tag.attributes.ref?.value
      const author = authors[Number(tag.attributes.authorId?.value)]
      if (!address || !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(address) || author === undefined)
        throw new Error("Invalid worksheet comment address or author")
      comments.push({ address, author, text: "" })
    }
  }
  xml.ontext = xml.oncdata = chunk => { value += chunk }
  xml.onclosetag = () => {
    if (stack.at(-1) === "author" && stack.join("/") === "comments/authors/author") authors.push(value)
    if (stack.at(-1) === "t") {
      const key = stack.join("/")
      if (key === "comments/commentList/comment/text/t" || key === "comments/commentList/comment/text/r/t")
        comments.at(-1)!.text += value
    }
    stack.pop()
  }
  xml.write(text).close()
  return comments
}

export function worksheetCommentIndex() {
  const notes = new Map<string, WorksheetComment[]>()
  const drawings = new Map<string, number>()
  const owners = new Map<string, { comments?: string; drawing?: string }>()
  return {
    read(name: string, text: string) {
      if (commentPart.test(name)) notes.set(name, readComments(text))
      if (drawingPart.test(name)) drawings.set(name, inspectNoteDrawing(text))
      const sheet = sheetRels.exec(name)?.[1]
      if (!sheet) return
      const links: { comments?: string; drawing?: string } = {}
      const xml = xmlParser(true, { xmlns: true, position: false })
      xml.onopentag = tag => {
        if (!("uri" in tag) || tag.local !== "Relationship") return
        const { Type, Target, TargetMode } = tag.attributes
        const type = Type?.value.split("/").at(-1)
        if (type !== "comments" && type !== "vmlDrawing") return
        const key = type === "comments" ? "comments" : "drawing"
        if (!Target || links[key] || (TargetMode && TargetMode.value !== "Internal"))
          throw new Error("Invalid worksheet note relationship")
        const target = path.posix.resolve("/xl/worksheets", Target.value).slice(1)
        if (!(key === "comments" ? commentPart : drawingPart).test(target))
          throw new Error("Invalid worksheet note part path")
        links[key] = target
      }
      xml.write(text).close()
      if (links.comments || links.drawing) owners.set("xl/worksheets/" + sheet, links)
    },
    resolve(sheet: string) {
      const links = owners.get(sheet)
      if (!links) return
      const comments = links.comments && notes.get(links.comments)
      if (!links.comments || !comments || (links.drawing && drawings.get(links.drawing) !== comments.length))
        throw new Error("Missing or inconsistent worksheet notes for " + sheet)
      owners.delete(sheet)
      notes.delete(links.comments)
      if (links.drawing) drawings.delete(links.drawing)
      return comments
    },
    finish() {
      if (owners.size || notes.size || drawings.size) throw new Error("Unbound worksheet note parts")
    },
  }
}
