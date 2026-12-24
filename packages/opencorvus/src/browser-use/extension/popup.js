"use strict"

const zh = chrome.i18n.getUILanguage().toLowerCase().startsWith("zh")
document.documentElement.lang = zh ? "zh-CN" : "en-US"
const messages = {
  control: ["Allow AI control", "允许 AI 控制"],
  hintLive: [
    "Ready. Ask AI in OpenCorvus to browse, fill forms, or read your signed-in tabs.",
    "已就绪。现在可以直接在 OpenCorvus 对话里让 AI 帮你操作当前浏览器。",
  ],
  hintPaused: [
    "AI control is paused. Turn the switch back on anytime to resume.",
    "已暂停控制。打开上方开关即可随时恢复。",
  ],
  hintOffline: [
    "OpenCorvus is not running yet. Open the app and this plugin will connect automatically.",
    "尚未检测到运行中的 OpenCorvus。启动应用后会自动连接，无需手动配置。",
  ],
  live: ["Connected", "已连接"],
  paused: ["Paused", "已暂停"],
  offline: ["Offline", "未连接"],
  openApp: ["Open OpenCorvus", "打开 OpenCorvus"],
  reconnect: ["Reconnect", "重新连接"],
  tabs: ["Browser tabs", "可操控标签页"],
  attached: ["In use", "AI 操作中"],
  active: ["Current", "当前"],
  empty: ["Open any web page to let AI see it here.", "打开任意网页后即可在这里看到它。"],
  advanced: ["Advanced connection settings", "高级连接设置"],
  serverLabel: ["Local service", "本机服务"],
  address: ["Local WebSocket URL", "本机 WebSocket 地址"],
  token: ["Pairing token", "配对令牌"],
  save: ["Save and connect", "保存并连接"],
  reset: ["Use automatic settings", "恢复自动配置"],
  invalid: ["Check the local relay address and pairing token.", "请检查本机中继地址和配对令牌。"],
  failed: ["Could not reach the extension. Try reconnecting.", "无法获取扩展状态，请尝试重新连接。"],
  unconfigured: ["Not configured", "未配置"],
}
const i = (key) => messages[key][zh ? 1 : 0]
const byId = (id) => document.getElementById(id)
for (const el of document.querySelectorAll("[data-i]")) el.textContent = i(el.dataset.i)
let version = 0
let busy = false
let previous
let currentServerUrl = ""

async function openOpenCorvusApp() {
  if (!currentServerUrl) return
  const targetPrefix = currentServerUrl.replace(/\/$/, "") + "/ui"
  const list = await chrome.tabs.query({}).catch(() => [])
  const existing = list.find((tab) => typeof tab.url === "string" && tab.url.startsWith(targetPrefix))
  if (existing && Number.isInteger(existing.id)) {
    await chrome.tabs.update(existing.id, { active: true })
    if (Number.isInteger(existing.windowId)) await chrome.windows.update(existing.windowId, { focused: true })
    window.close()
    return
  }
  await chrome.tabs.create({ url: targetPrefix + "/" })
  window.close()
}

async function request(type, data = {}) {
  if (busy) return
  const current = ++version
  busy = type !== "status"
  try {
    const result = await chrome.runtime.sendMessage({ type, ...data })
    if (current !== version) return
    if (result.error) {
      byId("error").textContent = i(type === "save" ? "invalid" : "failed")
      return
    }
    if (busy) byId("error").textContent = ""
    const state = result.paused ? "paused" : result.connected ? "live" : "offline"
    byId("state").className = state
    byId("state").textContent = i(state)
    byId("hint").textContent = i(state === "live" ? "hintLive" : state === "paused" ? "hintPaused" : "hintOffline")
    byId("control").disabled = false
    byId("control").checked = !result.paused
    currentServerUrl = result.serverUrl || ""
    byId("server").textContent = currentServerUrl || i("unconfigured")
    byId("openApp").disabled = !currentServerUrl
    byId("openApp").className = state === "live" ? "primary" : ""
    byId("reconnect").className = state === "offline" ? "primary" : ""
    if (previous === undefined || type === "reset" || type === "save") {
      byId("address").value = result.relayUrl || ""
      byId("token").value = ""
    }
    const visibleTabs = (result.tabs || []).filter(
      (tab) =>
        typeof tab.url === "string" &&
        (tab.url === "about:blank" || /^https?:\/\//i.test(tab.url)) &&
        !(currentServerUrl && tab.url.startsWith(currentServerUrl.replace(/\/$/, "") + "/ui")),
    )
    const key = JSON.stringify(visibleTabs)
    if (previous === key) return
    previous = key
    byId("count").textContent = visibleTabs.length.toLocaleString(document.documentElement.lang)
    const list = byId("tabs")
    list.replaceChildren()
    if (!visibleTabs.length) list.textContent = i("empty")
    for (const tab of visibleTabs.sort((a, b) => Number(b.active && b.focused) - Number(a.active && a.focused))) {
      const row = document.createElement("li")
      const text = document.createElement("span")
      text.textContent = tab.title || tab.url
      row.title = tab.url
      row.append(text)
      if (tab.active) row.className = "active"
      if (tab.attached || tab.active) {
        const mark = document.createElement("em")
        mark.textContent = i(tab.attached ? "attached" : "active")
        row.append(mark)
      }
      list.append(row)
    }
  } catch {
    byId("error").textContent = i("failed")
  } finally {
    if (current === version) busy = false
  }
}
byId("control").onchange = (event) => request("pause", { paused: !event.target.checked })
byId("openApp").onclick = () => void openOpenCorvusApp()
byId("reconnect").onclick = () => request("reconnect")
byId("reset").onclick = () => request("reset")
document.querySelector("form").onsubmit = (event) => {
  event.preventDefault()
  void request("save", { relayUrl: byId("address").value.trim(), token: byId("token").value.trim() })
}
void request("status")
setInterval(() => request("status"), 1000)
