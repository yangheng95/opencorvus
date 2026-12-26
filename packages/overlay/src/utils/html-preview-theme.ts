const ADAPTIVE_COLOR_SCHEME_PATTERN = /color-scheme\s*[:=]\s*["']?(?:light\s+dark|dark\s+light)/i
export const HTML_PREVIEW_THEME_MESSAGE = "opencorvus:theme"

/**
 * Enable live workbench palette synchronization for HTML previews that
 * explicitly opt into adaptive `light dark` color-scheme without recreating the
 * iframe document on theme switches or altering fixed-palette HTML pages.
 */
export function prepareThemedHtmlSrcdoc(html: string, initialScheme: "light" | "dark"): string {
  if (!ADAPTIVE_COLOR_SCHEME_PATTERN.test(html)) return html
  const bridge =
    `<style id="oc-theme-bridge">:root,body{color-scheme:${initialScheme} !important;}</style>` +
    `<script>(function(){var el=document.getElementById("oc-theme-bridge");window.addEventListener("message",function(e){if(!e.data||e.data.type!=="${HTML_PREVIEW_THEME_MESSAGE}")return;var s=e.data.scheme;if(s!=="light"&&s!=="dark")return;if(el)el.textContent=":root,body{color-scheme:"+s+" !important;}";});})();</script>`
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${bridge}</head>`)
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => `${match}${bridge}`)
  if (/<!doctype[^>]*>/i.test(html)) return html.replace(/<!doctype[^>]*>/i, (match) => `${match}${bridge}`)
  return `${bridge}${html}`
}
