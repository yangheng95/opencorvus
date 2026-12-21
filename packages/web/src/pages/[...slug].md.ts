import type { APIRoute } from "astro"
import en from "../content/i18n/en.json"
import zhCN from "../content/i18n/zh-CN.json"

export async function getStaticPaths() {
  const { getCollection } = await import("astro:content")
  const docs = await getCollection("docs")
  return docs.map(({ id, body }) => ({ params: { slug: id }, props: { body } }))
}

export const GET: APIRoute = ({ params, props }) => {
  const chinese = params.slug?.split("/")[0] === "zh-cn"
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Language": chinese ? "zh-CN" : "en",
  }
  if (typeof props.body !== "string") {
    return new Response((chinese ? zhCN : en)["app.docs.notFound"], { status: 404, headers })
  }
  return new Response(props.body, { headers })
}
