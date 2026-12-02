import { createRequire } from "node:module"

// Resolve the parser through the real release-artifact Azure consumer.
const root = createRequire(new URL("../../../../package.json", import.meta.url))
const artifact = createRequire(root.resolve("@actions/artifact"))
const storage = createRequire(artifact.resolve("@azure/storage-blob"))
const xml = createRequire(storage.resolve("@azure/core-xml"))
const { XMLParser, XMLValidator } = xml("fast-xml-parser")
const normal = new XMLParser().parse(
  "<EnumerationResults><Blobs><Blob><Name>订单.xml</Name><Properties><Content-Length>42</Content-Length></Properties></Blob></Blobs></EnumerationResults>",
  true,
)
const spaces = 200_000
const malformed = `<a${" ".repeat(spaces)}= b></a>`
if (process.argv[2] === "validate") {
  console.log(JSON.stringify({ normal, spaces, result: XMLValidator.validate(malformed) }))
} else if (process.argv[2] === "parse") {
  try {
    new XMLParser().parse(malformed, true)
    console.log(JSON.stringify({ normal, spaces, result: "parsed" }))
  } catch (error) {
    console.log(JSON.stringify({ normal, spaces, error: { name: error.name, message: error.message } }))
  }
} else throw new Error("Expected validate or parse")
