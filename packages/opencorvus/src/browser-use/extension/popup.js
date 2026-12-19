"use strict"

const zh = chrome.i18n.getUILanguage().toLowerCase().startsWith("zh")
document.documentElement.lang = zh ? "zh-CN" : "en-US"
const messages = {
  control: ["Allow AI control", "允许 AI 控制"],
  hint: [
    "Uses your open tabs and signed-in accounts. Pause to disconnect OpenCorvus from your tabs.",
    "使用当前浏览器的标签页和登录状态。暂停后，OpenCorvus 将断开对标签页的控制。",
  ],
  live: ["Connected", "已连接"],
  paused: ["Paused", "已暂停"],
  offline: ["Offline", "未连接"],
  reconnect: ["Reconnect", "重新连接"],
  tabs: ["Browser tabs", "浏览器标签页"],
  attached: ["Attached", "调试中"],
  active: ["Active", "当前"],
  empty: ["No tabs", "暂无标签页"],
  advanced: ["Advanced connection settings", "高级连接设置"],
  address: ["Local WebSocket URL", "本机 WebSocket 地址"],
  token: ["Pairing token", "配对令牌"],
  save: ["Save and connect", "保存并连接"],
  reset: ["Use automatic settings", "恢复自动配置"],
  invalid: ["Check the local relay address and pairing token.", "请检查本机中继地址和配对令牌。"],
  failed: ["Could not reach the extension. Try reconnecting.", "无法获取扩展状态，请尝试重新连接。"],
  unconfigured: ["No relay configured", "未配置中继"],
}
const i = (key) => messages[key][zh ? 1 : 0]
const byId = (id) => document.getElementById(id)
for (const el of document.querySelectorAll("[data-i]")) el.textContent = i(el.dataset.i)
let version = 0
let busy = false
let previous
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
    byId("control").disabled = false
    byId("control").checked = !result.paused
    byId("server").textContent = result.serverUrl || i("unconfigured")
    if (previous === undefined || type === "reset" || type === "save") {
      byId("address").value = result.relayUrl || ""
      byId("token").value = ""
    }
    const key = JSON.stringify(result.tabs)
    if (previous === key) return
    previous = key
    byId("count").textContent = result.tabs.length.toLocaleString(document.documentElement.lang)
    const list = byId("tabs")
    list.replaceChildren()
    if (!result.tabs.length) list.textContent = i("empty")
    for (const tab of result.tabs.sort((a, b) => Number(b.active && b.focused) - Number(a.active && a.focused))) {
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
byId("reconnect").onclick = () => request("reconnect")
byId("reset").onclick = () => request("reset")
document.querySelector("form").onsubmit = (event) => {
  event.preventDefault()
  void request("save", { relayUrl: byId("address").value.trim(), token: byId("token").value.trim() })
}
void request("status")
setInterval(() => request("status"), 1000)
