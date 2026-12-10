import { expect, test } from "bun:test"
import { createRequire } from "node:module"

const webRequire = createRequire(new URL("../package.json", import.meta.url))
const astroRequire = createRequire(webRequire.resolve("astro"))
const svgoRequire = createRequire(astroRequire.resolve("svgo"))
const { optimize } = astroRequire("svgo")
const { parse, stringify } = svgoRequire("css-what")
const overlayRequire = createRequire(new URL("../../overlay/package.json", import.meta.url))
const coreRequire = createRequire(overlayRequire.resolve("@univerjs/core"))
const protocolRequire = createRequire(coreRequire.resolve("@univerjs/protocol"))
const grpcRequire = createRequire(protocolRequire.resolve("@grpc/grpc-js"))
const loaderRequire = createRequire(grpcRequire.resolve("@grpc/proto-loader"))
const protobuf = loaderRequire("protobufjs")

test("the website optimizer consumes repaired selectors and preserves the rendered SVG shape", () => {
  const selector = '#plot\\{north\\} > rect[data-name="A&B"]'
  expect(parse(stringify(parse(selector)))).toEqual(parse(selector))
  expect(() => parse("rect{fill:red}")).toThrow(Error)
  const result = optimize('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><style>.plot{fill:red}</style><rect class="plot" width="12" height="8"/></svg>')
  expect(result.data).toBe('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><path d="M0 0h12v8H0z" style="fill:red"/></svg>')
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
