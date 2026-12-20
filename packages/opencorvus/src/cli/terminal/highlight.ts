import { paint, type Palette, type Role } from "./theme"

const keywords = {
  js: "as async await break case catch class const continue default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let new null of private protected public readonly return static super switch this throw true try type typeof undefined var void while yield satisfies declare namespace",
  python:
    "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case",
  rust: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while",
  go: "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
  shell:
    "case do done elif else esac export fi for function if in local readonly return set then until while echo printf source cd exit test true false",
  json: "true false null",
  sql: "alter and as asc begin by case commit create database delete desc distinct drop else end exists false from group having in index inner insert into is join left like limit not null on or order outer primary key right select set table then true union update values when where with",
  yaml: "true false null yes no on off",
  css: "important media supports import var calc rgb rgba url auto none inherit",
  html: "doctype",
  markdown: "",
}
type Language = keyof typeof keywords
const aliases: Record<string, Language> = {
  ts: "js",
  tsx: "js",
  javascript: "js",
  typescript: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  py: "python",
  rs: "rust",
  golang: "go",
  bash: "shell",
  zsh: "shell",
  sh: "shell",
  jsonc: "json",
  yml: "yaml",
  htm: "html",
  xml: "html",
  md: "markdown",
  mdx: "markdown",
}
const types = new Set(
  "string number boolean bigint symbol unknown any never bool byte int int32 int64 uint uint32 uint64 error float float32 float64 double char str list dict tuple set i8 i16 i32 i64 u8 u16 u32 u64 f32 f64 usize isize varchar text integer timestamp".split(
    " ",
  ),
)

/** One lexer per fence. Only block comments and template literals span lines. */
export function highlighter(info: string, options: Palette) {
  const name = info.split(/\s+/)[0]!.toLowerCase()
  const lang = Object.hasOwn(aliases, name)
    ? aliases[name]
    : Object.hasOwn(keywords, name)
      ? (name as Language)
      : undefined
  if (!lang || (!options.color && !options.depth)) return (line: string) => line
  const reserved = new Set(keywords[lang].split(" "))
  const hash = ["python", "shell", "yaml"].includes(lang)
  const slash = ["js", "go", "rust"].includes(lang) || name === "jsonc"
  const markup = lang === "html" || lang === "markdown"
  const block = slash || lang === "css" || lang === "sql"
  const token = /[a-zA-Z_$][\w$]*|0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?|[^\S\n]+|./uy
  let close = ""
  let multiline: Role = "codeComment"
  return (line: string) => {
    if (lang === "markdown" && /^\s*(?:#{1,6} |>|[-*+] )/.test(line)) return paint(options, "codeKeyword", line)
    let out = ""
    for (let i = 0; i < line.length; ) {
      const start = i
      const ch = line[i]!
      let role: Role | undefined
      if (
        !close &&
        ((hash && ch === "#") || (slash && line.startsWith("//", i)) || (lang === "sql" && line.startsWith("--", i)))
      )
        return out + paint(options, "codeComment", line.slice(i))
      if (!close && ((block && line.startsWith("/*", i)) || (markup && line.startsWith("<!--", i)))) {
        close = markup ? "-->" : "*/"
        i += markup ? 4 : 2
        multiline = "codeComment"
      }
      if (!close && (ch === '"' || ch === "'" || ch === "\x60")) {
        close = ch
        multiline = "codeString"
        i++
      }
      if (close) {
        role = multiline
        while (i < line.length) {
          if (line.startsWith(close, i)) {
            i += close.length
            close = ""
            break
          }
          i += multiline === "codeString" && line[i] === "\\" ? 2 : 1
        }
        if (multiline === "codeString" && close !== "\x60") close = ""
      } else {
        token.lastIndex = i
        const word = token.exec(line)![0]
        i += word.length
        const key = lang === "sql" || lang === "yaml" ? word.toLowerCase() : word
        if (/^\d/.test(word)) role = "codeNumber"
        else if (reserved.has(key)) role = "codeKeyword"
        else if (markup && (line[start - 1] === "<" || line.slice(start - 2, start) === "</")) role = "codeKeyword"
        else if (types.has(key) || /^[A-Z]/.test(word) || (lang === "shell" && word.startsWith("$"))) role = "codeType"
        else if (lang === "css" && ch === "#") role = "codeNumber"
      }
      if (
        role !== "codeComment" &&
        /[\w"']/.test(ch) &&
        ((["json", "yaml", "css", "js"].includes(lang) && /^\s*:/.test(line.slice(i))) ||
          (lang === "html" && /^\s*=/.test(line.slice(i))))
      )
        role = "codeType"
      const text = line.slice(start, i)
      out += role ? paint(options, role, text) : text
    }
    return out
  }
}
