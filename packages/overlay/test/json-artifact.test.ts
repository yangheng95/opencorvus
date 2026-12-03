import { expect, test } from "bun:test"
import { jsonArtifactTree } from "../src/services/json-artifact"

test.each([
  ["null", "null"],
  ["false", "false"],
  ["true", "true"],
  ["0", "0"],
  ["1e400", "1e400"],
  ["-1e400", "-1e400"],
  ["1e-400", "1e-400"],
  ["-0", "-0"],
  ["-0.0000", "-0.0000"],
  ["1.2300", "1.2300"],
  ["9007199254740993", "9007199254740993"],
  ["-9007199254740995", "-9007199254740995"],
  ["0.123456789012345678901234567890", "0.123456789012345678901234567890"],
  ["12.3400E+009", "12.3400E+009"],
  ['"0"', '"0"'],
  ['"false"', '"false"'],
  ['"null"', '"null"'],
  ['""', '""'],
  ["{}", "{}"],
  ["[]", "[]"],
])("JSON root %s has its typed description", (source, description) => {
  expect(jsonArtifactTree("result.json", source)).toEqual({
    schemaVersion: "1",
    renderer: "tree@1",
    title: "result.json",
    nodes: [{ id: "json-0", label: "result.json", description }],
    defaultExpandedDepth: 2,
  })
})

test("JSON containers retain field order, array positions and parent identities", () => {
  expect(jsonArtifactTree("values.json", '{"items":[false,"false",0,"0",null,"",{},[]]}').nodes).toEqual([
    { id: "json-0", label: "values.json", description: "{…}" },
    { id: "json-1", label: "items", parentID: "json-0", description: "[…]" },
    { id: "json-2", label: "[0]", parentID: "json-1", description: "false" },
    { id: "json-3", label: "[1]", parentID: "json-1", description: '"false"' },
    { id: "json-4", label: "[2]", parentID: "json-1", description: "0" },
    { id: "json-5", label: "[3]", parentID: "json-1", description: '"0"' },
    { id: "json-6", label: "[4]", parentID: "json-1", description: "null" },
    { id: "json-7", label: "[5]", parentID: "json-1", description: '""' },
    { id: "json-8", label: "[6]", parentID: "json-1", description: "{}" },
    { id: "json-9", label: "[7]", parentID: "json-1", description: "[]" },
  ])
})

test("authored object members retain numeric key order, escaped names and repeated keys", () => {
  expect(
    jsonArtifactTree("members.json", '{"10":10,"2":2,"00":-0,"\\u0032":1e-400,"__proto__":{},"2":1.2300}').nodes,
  ).toEqual([
    { id: "json-0", label: "members.json", description: "{…}" },
    { id: "json-1", label: "10", parentID: "json-0", description: "10" },
    { id: "json-2", label: "2", parentID: "json-0", description: "2" },
    { id: "json-3", label: "00", parentID: "json-0", description: "-0" },
    { id: "json-4", label: "2", parentID: "json-0", description: "1e-400" },
    { id: "json-5", label: "__proto__", parentID: "json-0", description: "{}" },
    { id: "json-6", label: "2", parentID: "json-0", description: "1.2300" },
  ])
})

test("signed nested JSON uses source offsets after non-BMP text and retains exact number tokens", () => {
  expect(
    jsonArtifactTree(
      "precision.json",
      '\uFEFF{\r\n"😀":"保留\uFEFF", "numbers":[9007199254740993,0.123456789012345678901234567890,1e400,1e-400,-0,-0.0000,1.2300]}',
    ).nodes,
  ).toEqual([
    { id: "json-0", label: "precision.json", description: "{…}" },
    { id: "json-1", label: "😀", parentID: "json-0", description: '"保留\uFEFF"' },
    { id: "json-2", label: "numbers", parentID: "json-0", description: "[…]" },
    { id: "json-3", label: "[0]", parentID: "json-2", description: "9007199254740993" },
    { id: "json-4", label: "[1]", parentID: "json-2", description: "0.123456789012345678901234567890" },
    { id: "json-5", label: "[2]", parentID: "json-2", description: "1e400" },
    { id: "json-6", label: "[3]", parentID: "json-2", description: "1e-400" },
    { id: "json-7", label: "[4]", parentID: "json-2", description: "-0" },
    { id: "json-8", label: "[5]", parentID: "json-2", description: "-0.0000" },
    { id: "json-9", label: "[6]", parentID: "json-2", description: "1.2300" },
  ])
})

test("JSON string literals preserve visible whitespace, control escapes, quotes and Chinese", () => {
  expect(jsonArtifactTree("text.json", '"  第一行\\n第二行\\t\\"quoted\\"\\\\尾  "').nodes).toEqual([
    { id: "json-0", label: "text.json", description: '"  第一行\\n第二行\\t\\"quoted\\"\\\\尾  "' },
  ])
})

test("a signed JSON object keeps authored keys, string contents and typed leaves", () => {
  const source = '\uFEFF{\r\n"\uFEFFkey":"\uFEFF value ","flags":[false,null,0,""]\r\n}'
  expect(jsonArtifactTree("signed.json", source).nodes).toEqual([
    { id: "json-0", label: "signed.json", description: "{…}" },
    { id: "json-1", label: "\uFEFFkey", parentID: "json-0", description: '"\uFEFF value "' },
    { id: "json-2", label: "flags", parentID: "json-0", description: "[…]" },
    { id: "json-3", label: "[0]", parentID: "json-2", description: "false" },
    { id: "json-4", label: "[1]", parentID: "json-2", description: "null" },
    { id: "json-5", label: "[2]", parentID: "json-2", description: "0" },
    { id: "json-6", label: "[3]", parentID: "json-2", description: '""' },
  ])
})

test("a signed JSON array retains its element positions and literal signature value", () => {
  expect(jsonArtifactTree("array.json", '\uFEFF ["\uFEFF原值",{}]').nodes).toEqual([
    { id: "json-0", label: "array.json", description: "[…]" },
    { id: "json-1", label: "[0]", parentID: "json-0", description: '"\uFEFF原值"' },
    { id: "json-2", label: "[1]", parentID: "json-0", description: "{}" },
  ])
})

test.each([
  ["null", "null"],
  ["false", "false"],
  ["0", "0"],
  ['"\uFEFF原值"', '"\uFEFF原值"'],
])("a signed JSON scalar %s has its typed root value", (source, description) => {
  expect(jsonArtifactTree("scalar.json", `\uFEFF\r\n${source}`).nodes).toEqual([
    { id: "json-0", label: "scalar.json", description },
  ])
})

test.each([
  '\uFEFF{"unfinished":}',
  "\uFEFF\uFEFF{}",
  "",
  "01",
  "1e",
  "NaN",
  "Infinity",
  '{"a":1,}',
  "[1,]",
  "// comment\n{}",
  "{} /* comment */",
  "{} {}",
])("invalid JSON %j reports SyntaxError", (source) => {
  expect(() => jsonArtifactTree("invalid.json", source)).toThrow(SyntaxError)
})

test("syntax diagnostics use the original UTF-16 position after the signature", () => {
  expect(() => jsonArtifactTree("invalid.json", '\uFEFF{"😀":}')).toThrow(
    new SyntaxError("ValueExpected at position 7"),
  )
})
