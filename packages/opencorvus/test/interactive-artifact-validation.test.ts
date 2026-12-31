import { expect, test } from "bun:test"
import { InteractiveArtifactPayload } from "@/interactive-artifact/schema"
import { validateInteractiveArtifact } from "@/interactive-artifact/persist"

test("iterative tree validation resolves deep ancestry, forests and shared parents", () => {
  const tree = { renderer: "tree@1", title: "Links", schemaVersion: "1" }
  const chain = Array.from({ length: 10000 }, (_, i) => ({
    id: String(i),
    label: String(i),
    parentID: i ? String(i - 1) : undefined,
  })).reverse()
  const forest = chain.map((node, i) => ({ ...node, parentID: i < 5000 ? "1" : undefined }))
  for (const nodes of [chain, forest]) {
    const result = InteractiveArtifactPayload.parse({ ...tree, nodes })
    if (result.renderer !== "tree@1") throw new Error(result.renderer)
    expect([result.nodes.length, result.nodes[0], result.nodes.at(-1)]).toEqual([10000, nodes[0], nodes.at(-1)])
  }
  const result = InteractiveArtifactPayload.safeParse({
    ...tree,
    nodes: [
      { id: "A", label: "A", parentID: "B" },
      { id: "B", label: "B", parentID: "A" },
    ],
  })
  expect(result.error?.issues[0]).toMatchObject({ path: ["nodes"], message: "tree parent references must be acyclic" })
})

test("attachment verification bounds simultaneous publications and preserves source order", async () => {
  const bytes = Buffer.from("image")
  const slides = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    title: "Section",
    markdown: "",
    imageAlt: "chart",
    image: { url: "/attachment/project/chart" + index, mime: "image/png", sha: "a".repeat(64), size: bytes.length },
  }))
  const payload = InteractiveArtifactPayload.parse({
    schemaVersion: "1",
    title: "Analysis",
    renderer: "presentation@1",
    slides,
  })
  let active = 0,
    peak = 0
  const orders = await Promise.all(
    Array.from({ length: 8 }, async () => {
      const order: string[] = []
      await validateInteractiveArtifact(payload, async (ref) => {
        peak = Math.max(peak, ++active)
        await Bun.sleep(1)
        active--
        order.push(ref.url)
        return { reference: slides[order.length - 1]!.image, bytes }
      })
      return order
    }),
  )
  expect(peak).toBe(4)
  for (const order of orders) expect(order).toEqual(slides.map((s) => s.image.url))
  const controller = new AbortController()
  await expect(
    validateInteractiveArtifact(
      payload,
      async () => {
        controller.abort(new Error("reader retired"))
        return { reference: slides[0]!.image, bytes }
      },
      controller.signal,
    ),
  ).rejects.toThrow("reader retired")
})

test("binary glTF validates framing and uses the JSON resource policy", async () => {
  const model = (uri: string) => {
    const json = JSON.stringify({ asset: { version: "2.0" }, images: [{ uri }] })
    const bytes = Buffer.alloc(20 + 4 * Math.ceil(json.length / 4), 32)
    bytes.write("glTF")
    bytes.writeUInt32LE(2, 4)
    bytes.writeUInt32LE(bytes.length, 8)
    bytes.writeUInt32LE(bytes.length - 20, 12)
    bytes.write("JSON", 16)
    bytes.write(json, 20)
    return bytes
  }
  const verify = async (bytes: Buffer, mime = "model/gltf-binary", name = "scene.glb") => {
    const source = { url: "/attachment/project/" + name, mime, sha: "b".repeat(64), size: bytes.length }
    const payload = InteractiveArtifactPayload.parse({
      schemaVersion: "1", title: "Scene", renderer: "model-3d@1", source, alt: "Embedded model",
    })
    await validateInteractiveArtifact(payload, async () => ({ reference: source, bytes }))
    return payload.renderer
  }
  const good = model("data:image/png;base64,AA==")
  expect(await verify(good)).toBe("model-3d@1")
  const generic = "application/octet-stream"
  expect(await verify(good, generic, "gate.GLB")).toBe("model-3d@1")
  expect(await verify(Buffer.from('{"asset":{"version":"2.0"}}'), generic, "gate.gltf")).toBe("model-3d@1")
  await expect(verify(Buffer.from("not a model"), generic)).rejects.toThrow("Invalid binary glTF 2.0 container")
  await expect(verify(model("other.png"), generic)).rejects.toThrow("resources must be embedded data URIs")
  await expect(verify(good, "image/png")).rejects.toThrow("3D model attachment")
  await expect(verify(good, generic, "gate.bin")).rejects.toThrow("3D model attachment")
  for (const offset of [0, 4, 8, 12, 16]) {
    const damaged = Buffer.from(good)
    damaged.writeUInt32LE(3, offset)
    await expect(verify(damaged)).rejects.toThrow("Invalid binary glTF 2.0 container")
  }
  await expect(verify(model("other.png"))).rejects.toThrow("resources must be embedded data URIs")
})
