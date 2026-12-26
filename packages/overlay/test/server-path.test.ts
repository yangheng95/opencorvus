import { expect, test } from "bun:test"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import {
  classifyProjectPathInput,
  decodeMarkdownFilePath,
  normalizeProjectFilePath,
  normalizeWorkspaceDirectoryInput,
  parentProjectPath,
  pathWithForwardSeparators,
  projectFileLocation,
  resolveDocumentFilePath,
  serverFileUrlPath,
  shortestDistinctPathSuffixLengths,
} from "../src/utils/server-path"
import { projectDirectoryKey } from "../src/utils/project-directory"

test("file label keeps ordinary names and gives significant spaces a reversible single-line form", () => {
  expect(filePathLabel("Plans/Parcel manifest.txt")).toBe("Plans/Parcel manifest.txt")
  const name = "  b632-parcel.txt"
  expect(filePathLabel(name)).toBe('"\\u0020\\u0020b632-parcel.txt"')
  const nested = "North / inbound  parcel.txt "
  expect(filePathLabel(nested)).toBe('"North\\u0020/\\u0020inbound\\u0020\\u0020parcel.txt\\u0020"')
  const quoted = '"\\u0020parcel"\t.txt'
  expect(JSON.parse(filePathLabel(quoted))).toBe(quoted)
})

test.each([
  ['  "C:\\Work\\Team folder"  ', "C:\\Work\\Team folder"],
  ['"\\\\host\\share\\Team folder"', "\\\\host\\share\\Team folder"],
  ['"/home/team/two  names"', "/home/team/two  names"],
  ['"/home/team/say "hello""', '/home/team/say "hello"'],
  [" /home/team/two  names ", "/home/team/two  names"],
  ['"C:\\Work\\Team folder', '"C:\\Work\\Team folder'],
])("workspace input %s resolves to the literal form %s", (input, expected) => {
  expect(normalizeWorkspaceDirectoryInput(input)).toBe(expected)
})

test("relative result parents keep distinguishing ancestry, including the project root", () => {
  const paths = [[], ["warehouse", "north", "notes"], ["warehouse", "south", "notes"], ["warehouse", "receiving"]]
  const lengths = shortestDistinctPathSuffixLengths(paths)
  expect(paths.map((path, index) => path.slice(-lengths[index]!).join("/"))).toEqual([
    "",
    "north/notes",
    "south/notes",
    "receiving",
  ])
})

test.each([
  ["file:///C:/Repo/second%20sample.txt", "C:/Repo", "C:/Repo/second sample.txt"],
  ["file://host/share/Repo/100%25%20Ready%23.txt", "//host/share/Repo", "//host/share/Repo/100% Ready#.txt"],
  ["file:///repo/%E8%B5%84%E6%96%99%20%2520.txt", "/repo", "/repo/资料 %20.txt"],
  ["file://localhost/repo/notes%5Cname.txt?start=3&end=4", "/repo", "/repo/notes\\name.txt"],
])("server file URL %s retains the path for %s", (url, directory, expected) => {
  expect(serverFileUrlPath(url, directory)).toBe(expected)
})

test.each([
  ["https://host/repo/file.txt", "/repo"],
  ["file://host/repo/file.txt", "/repo"],
  ["file:///C:/Repo/path%5Cname.txt", "C:/Repo"],
  ["file:///repo/path%2Fname.txt", "/repo"],
  ["file:///repo/file.txt", "C:/Repo"],
])("invalid server file URL %s for %s has an explicit type error", (url, directory) => {
  expect(() => serverFileUrlPath(url, directory)).toThrow(TypeError)
})

test.each([
  ["./chart-100%.png", "./chart-100%.png"],
  ["./word%20notes-100%.md", "./word notes-100%.md"],
  ["./图%20标%20%23100%25.png", "./图 标 #100%.png"],
  ["./保留%20%2523.md", "./保留 %23.md"],
  ["../%E8%B5%84%E6%96%99%26%2B.md", "../资料&+.md"],
])("decodes Markdown file destination %s as exact path %s", (reference, expected) => {
  expect(decodeMarkdownFilePath(reference)).toBe(expected)
})

test("malformed UTF-8 escape bytes in a Markdown file destination raise a URIError", () => {
  expect(() => decodeMarkdownFilePath("./%E0%A4.md")).toThrow(URIError)
})

test.each([
  ["C:/repo", "notes/guide.md", "photo.png", "notes/photo.png"],
  ["C:/repo", "notes/guide.md", "../report.md", "report.md"],
  ["/repo", "notes/guide.md", "./photo.png", "notes/photo.png"],
  ["/repo", "notes/guide.md", "../notes/photo.png", "notes/photo.png"],
  ["/repo", "notes/guide.md", "file\\name.png", "notes/file\\name.png"],
  ["C:/repo", "guide.md", "C:/Other/Photo.png", "C:/Other/Photo.png"],
])("document resources resolve %s / %s / %s", (directory, path, reference, expected) => {
  expect(resolveDocumentFilePath(reference, { directory, path })).toBe(expected)
})

test("absolute source documents retain the server parent and filename identity", () => {
  expect(resolveDocumentFilePath("../Photo.PNG", {
    directory: "C:/repo", path: "C:\\sources\\docs\\guide.md", sourceAbsolutePath: "C:\\sources\\docs\\guide.md",
  })).toBe("C:/sources/Photo.PNG")
  expect(resolveDocumentFilePath("image\\name.png", {
    directory: "/repo", path: "/sources/guide.md", sourceAbsolutePath: "/sources/guide.md",
  })).toBe("/sources/image\\name.png")
})

test.each([
  ["C:/repo", "folder\\ name.md", "folder/ name.md"],
  ["\\\\server\\share\\repo", "folder\\ name.md", "folder/ name.md"],
  ["/repo", "folder\\name.md", "folder\\name.md"],
  ["/repo", " folder/name.md ", " folder/name.md "],
  ["/repo", "folder\\/name.md", "folder\\/name.md"],
])("project-relative keys preserve server filename characters for %s", (directory, input, expected) => {
  expect(normalizeProjectFilePath(input, directory)).toBe(expected)
})

test("absolute path presentation retains roots, case and filename whitespace", () => {
  expect(pathWithForwardSeparators("C:\\Folder\\ File.md", "C:\\repo")).toBe("C:/Folder/ File.md")
  expect(pathWithForwardSeparators("/Folder/file\\name.md ", "/repo")).toBe("/Folder/file\\name.md ")
})

test.each([
  ["C:\\Work\\North", "records\\Intake Notes\\Check.txt", "records/Intake Notes"],
  ["\\\\host\\share\\repo", "README.md", ""],
  ["/repo", "records/Side\\Name /file.txt", "records/Side\\Name "],
])("the project parent in %s names the containing directory of %s", (directory, path, expected) => {
  expect(parentProjectPath(path, directory)).toBe(expected)
})

test.each([
  ["C:\\Work\\North", "records/Intake Notes/Check.txt", "C:/Work/North/records/Intake Notes/Check.txt"],
  ["\\\\host\\share\\", "records/Intake Notes", "//host/share/records/Intake Notes"],
  ["/repo/South/", "records/Check\\Name.txt ", "/repo/South/records/Check\\Name.txt "],
])("project location within %s names %s precisely", (directory, path, expected) => {
  expect(projectFileLocation({ directory, path })).toBe(expected)
})

test.each([
  ["C:/repo", "/dest/file.md", "rooted"],
  ["C:/repo", "\\dest\\file.md", "rooted"],
  ["C:/repo", "D:\\dest\\file.md", "rooted"],
  ["C:/repo", "D:dest\\file.md", "rooted"],
  ["C:/repo", "\\\\host\\share\\file.md", "rooted"],
  ["\\\\host\\share\\repo", "\\dest\\file.md", "rooted"],
  ["C:/repo", ".\\dest\\ file.md", "relative"],
  ["C:/repo", ".", "relative"],
  ["/repo", "/dest/file.md", "rooted"],
  ["/repo", "\\dest\\file.md", "relative"],
  ["/repo", "D:/dest/file.md", "relative"],
  ["/repo", " /dest/ File.md ", "relative"],
] as const)("raw project path syntax for %s / %s is %s", (directory, input, expected) => {
  expect(classifyProjectPathInput(input, directory)).toBe(expected)
})

test.each([
  ["/repo", "./README.md", "README.md"],
  ["/repo", "folder/../README.md", "README.md"],
  ["/repo", "missing/../README.md", "README.md"],
  ["/repo", "../repo/README.md", "README.md"],
  ["/repo", "../../repo/README.md", "README.md"],
  ["/repo", "../../../outside.md", "../outside.md"],
  ["/repo", "../outside.md", "../outside.md"],
  ["/", "../../README.md", "README.md"],
  ["C:/repo", ".\\README.md", "README.md"],
  ["C:/repo", "folder\\..\\README.md", "README.md"],
  ["C:/repo", "..\\repo\\README.md", "README.md"],
  ["C:/Repo", "../repo/Note.MD", "Note.MD"],
  ["C:/Repo", "../../REPO/Note.MD", "Note.MD"],
  ["C:/repo", "..\\..\\repo\\README.md", "README.md"],
  ["C:/repo", "..\\..\\..\\outside.md", "../outside.md"],
  ["C:/", "../../README.md", "README.md"],
  ["//host/share/repo", "../repo/README.md", "README.md"],
  ["//Host/Share/Repo", "../repo/Note.MD", "Note.MD"],
  ["//Host/Share/Repo", "../../REPO/Note.MD", "Note.MD"],
  ["//host/share/repo", "../../repo/README.md", "README.md"],
  ["//host/share/repo", "../../../outside.md", "../outside.md"],
  ["//host/share", "../../README.md", "README.md"],
  ["/repo", "./资料/../ Note.md ", " Note.md "],
  ["/repo", "./file\\name.md ", "file\\name.md "],
  ["/repo", "folder\\/../file\\name.md", "file\\name.md"],
  ["/repo", "./ . /file.md", " . /file.md"],
  ["/repo", "./link/file.md", "link/file.md"],
  ["/repo", "./README.MD", "README.MD"],
])("project keys resolve server lexical location for %s / %s", (directory, input, expected) => {
  expect(normalizeProjectFilePath(input, directory)).toBe(expected)
})

test.each([
  ["  C:\\Repo\\sub\\..\\ ", "c:/repo"],
  ["C:Repo/./sub/..", "c:repo"],
  ["C:../Repo", "c:../repo"],
  ["C:/../../../Repo", "c:/repo"],
  ["//HOST/Share/Repo/../../..", "//host/share"],
  ["/Repo/sub/..", "/Repo"],
  ["/Repo\\sub/..", "/"],
  ["/Repo\\sub/notes", "/Repo\\sub/notes"],
  ["C:Repo\\sub\\..", "c:repo"],
  ["../Repo/sub/..", "../Repo"],
  ["/", "/"],
  ["C:/", "c:/"],
  ["C:", "c:"],
  ["", "__opencorvus_unassigned_project__"],
])("project directory identity follows the server syntax for %s", (input, expected) => {
  expect(projectDirectoryKey(input)).toBe(expected)
})
