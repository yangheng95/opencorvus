import { expect, test } from "bun:test"
import { createRequire } from "node:module"

const webRequire = createRequire(new URL("../package.json", import.meta.url))
const astroRequire = createRequire(webRequire.resolve("astro"))
const svgoRequire = createRequire(astroRequire.resolve("svgo"))
const { parse, stringify } = svgoRequire("css-what")
const overlayRequire = createRequire(new URL("../../overlay/package.json", import.meta.url))
const coreRequire = createRequire(overlayRequire.resolve("@univerjs/core"))
const protocolRequire = createRequire(coreRequire.resolve("@univerjs/protocol"))
const grpcRequire = createRequire(protocolRequire.resolve("@grpc/grpc-js"))
const loaderRequire = createRequire(grpcRequire.resolve("@grpc/proto-loader"))
const protobuf = loaderRequire("protobufjs")

test("the website optimizer's selector parser round-trips escaped names and rejects malformed selectors", () => {
  const selector = '#plot\\{north\\} > rect[data-name="A&B"]'
  expect(parse(stringify(parse(selector)))).toEqual(parse(selector))
  expect(() => parse("rect{fill:red}")).toThrow(Error)
})

test("the workbook protocol consumer retains typed protobuf round trips and bounded field errors", () => {
  const root = protobuf.Root.fromJSON({ nested: { Receipt: { fields: {
    name: { type: "string", id: 1 }, count: { type: "uint32", id: 2 },
  } } } })
  const type = root.lookupType("Receipt")
  const input = { name: "交付 Ω", count: 127 }
  const encoded = type.encode(type.fromObject(input)).finish()
  expect(type.toObject(type.decode(encoded))).toEqual(input)
  expect(() => type.decode(Uint8Array.from([0x0a, 0x04, 0x41]))).toThrow(RangeError)
})
