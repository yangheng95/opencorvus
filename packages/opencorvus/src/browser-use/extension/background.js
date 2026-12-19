let socket, reconnectTimer, heartbeat, config
let connected = false
let paused = false
let attempts = 0
let generation = 0
let revision = 0
const attached = new Set()
const changes = new Map()
const browserName = /Edg\//.test(navigator.userAgent) ? "Edge" : "Chrome"

function badge() {
  const [text, color] = paused
    ? ["||", "#c0600e"]
    : !connected
      ? ["OFF", "#626a79"]
      : attached.size
        ? [String(attached.size), "#1d63d4"]
        : ["ON", "#087e57"]
  chrome.action.setBadgeBackgroundColor({ color })
  chrome.action.setBadgeText({ text })
}

function relayAddress(value) {
  const url = new URL(value)
  if (
    url.protocol !== "ws:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/global/browser-extension/ws"
  ) {
    throw new Error("Invalid local relay")
  }
  return url.href
}

async function settings() {
  const saved = await chrome.storage.local.get(["relay", "paused"])
  const input =
    saved.relay || (await (await fetch(chrome.runtime.getURL("relay-config.json"), { cache: "no-store" })).json())
  const relayUrl = relayAddress(input.relayUrl)
  return { relayUrl, token: input.token, serverUrl: "http://" + new URL(relayUrl).host, paused: !!saved.paused }
}

function describe(tab, focusedWindow) {
  return {
    id: tab.id,
    windowId: tab.windowId,
    active: tab.active,
    focused: tab.windowId === focusedWindow,
    url: tab.pendingUrl || tab.url || "",
    title: tab.title || "",
    attached: attached.has(tab.id),
  }
}

async function tabs() {
  const [list, focused] = await Promise.all([chrome.tabs.query({}), chrome.windows.getLastFocused().catch(() => null)])
  return list.filter((tab) => Number.isInteger(tab.id)).map((tab) => describe(tab, focused?.id))
}

function send(ws, message) {
  if (ws === socket && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
}

async function changed() {
  const current = ++revision
  badge()
  if (!connected) return
  const ws = socket
  const list = await tabs()
  if (current === revision && connected) send(ws, { type: "tabs_changed", paused, tabs: list })
}

// Serialize only attach/detach for each physical tab. Debugger commands may
// depend on events from other in-flight calls, so they must remain concurrent.
function change(tabId, run) {
  const previous = changes.get(tabId) || Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(run)
    .finally(() => {
      if (changes.get(tabId) === next) changes.delete(tabId)
    })
  changes.set(tabId, next)
  return next
}

function detach(tabId) {
  return change(tabId, async () => {
    if (!attached.has(tabId)) return
    await chrome.debugger.detach({ tabId }).catch(() => {})
    attached.delete(tabId)
    await changed()
  })
}

function detachAll() {
  return Promise.all([...new Set([...changes.keys(), ...attached])].map(detach))
}

async function command(ws, method, params) {
  const { tabId, childSessionId } = params
  if (method === "tabs.list") return tabs()
  if (method === "debugger.detach") return detach(tabId)
  if (!connected || paused || ws !== socket) throw new Error("Control unavailable")
  switch (method) {
    case "tabs.create": {
      if (!canAttach(params.url, config.serverUrl)) throw new Error("Protected URL")
      const tab = await chrome.tabs.create({ url: params.url, active: true })
      return describe(tab, tab.windowId)
    }
    case "tabs.remove":
      return chrome.tabs.remove(tabId)
    case "tabs.activate": {
      const tab = await chrome.tabs.update(tabId, { active: true })
      await chrome.windows.update(tab.windowId, { focused: true })
      return
    }
    case "debugger.attach":
      return change(tabId, async () => {
        const tab = await chrome.tabs.get(tabId)
        if (paused || ws !== socket || !canAttach(tab.pendingUrl || tab.url, config.serverUrl))
          throw new Error("Protected tab")
        if (!attached.has(tabId)) {
          await chrome.debugger.attach({ tabId }, "1.3")
          attached.add(tabId)
          await changed()
        }
      })
    case "debugger.sendCommand": {
      if (!attached.has(tabId)) throw new Error("Tab detached")
      const source = childSessionId ? { tabId, sessionId: childSessionId } : { tabId }
      return chrome.debugger.sendCommand(source, params.method, params.params)
    }
    default:
      throw new Error("Unknown relay request")
  }
}

function retry() {
  clearTimeout(reconnectTimer)
  reconnectTimer = setTimeout(connect, Math.min(30000, 1000 * 2 ** attempts++))
}

async function connect() {
  const current = ++generation
  clearTimeout(reconnectTimer)
  clearInterval(heartbeat)
  const old = socket
  socket = undefined
  connected = false
  old?.close()
  badge()
  try {
    await detachAll()
    const next = await settings()
    if (generation !== current) return
    config = next
    paused = next.paused
    badge()
    const ws = (socket = new WebSocket(config.relayUrl))
    ws.onopen = async () => {
      try {
        send(ws, {
          type: "hello",
          token: next.token,
          extensionVersion: chrome.runtime.getManifest().version,
          browserName,
          userAgent: navigator.userAgent,
          paused,
          tabs: await tabs(),
        })
      } catch {
        ws.close()
      }
    }
    ws.onmessage = async (event) => {
      if (ws !== socket) return
      const message = JSON.parse(event.data)
      if (message.type === "ready") {
        connected = true
        attempts = 0
        heartbeat = setInterval(() => send(ws, { type: "ping" }), 20000)
        await changed()
      } else if (message.type === "request") {
        const { id, method, params } = message
        try {
          const result = await command(ws, method, params)
          send(ws, { type: "response", id, result: result ?? {} })
        } catch (error) {
          send(ws, { type: "error", id, error: error.message })
        }
      }
    }
    ws.onclose = async (event) => {
      if (ws !== socket) return
      clearInterval(heartbeat)
      socket = undefined
      connected = false
      badge()
      void detachAll()
      // A newly paired browser took over. Don't let two profiles evict
      // each other repeatedly. The toolbar can explicitly reconnect.
      if (event.code === 4002) await chrome.storage.session.set({ replaced: true })
      else retry()
    }
  } catch {
    if (generation === current) retry()
  }
}

async function setPaused(value) {
  paused = value
  await chrome.storage.local.set({ paused })
  await changed()
  if (paused) await detachAll()
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (connected && !paused && attached.has(source.tabId)) {
    send(socket, { type: "event", tabId: source.tabId, childSessionId: source.sessionId, method, params })
  }
})
chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  attached.delete(tabId)
  if (connected) send(socket, { type: "detached", tabId, reason })
  if (reason === "canceled_by_user") void setPaused(true)
  else void changed()
})
chrome.tabs.onCreated.addListener(changed)
chrome.tabs.onActivated.addListener(changed)
chrome.windows.onFocusChanged.addListener(changed)
chrome.tabs.onRemoved.addListener((id) => {
  attached.delete(id)
  void changed()
})
chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.url && attached.has(id) && !canAttach(info.url, config.serverUrl)) void detach(id)
  void changed()
})

async function popup(message) {
  if (["save", "reset", "reconnect"].includes(message.type)) await chrome.storage.session.remove("replaced")
  switch (message.type) {
    case "pause":
      await setPaused(!!message.paused)
      break
    case "save": {
      const relayUrl = relayAddress(message.relayUrl)
      if (!/^[a-f0-9]{64}$/.test(message.token)) throw new Error("Invalid pairing token")
      await chrome.storage.local.set({ relay: { relayUrl, token: message.token } })
      await connect()
      break
    }
    case "reset":
      await chrome.storage.local.remove("relay")
      await connect()
      break
    case "reconnect":
      await connect()
      break
    case "status":
      break
    default:
      throw new Error("Invalid message")
  }
  return {
    connected,
    paused,
    browserName,
    relayUrl: config?.relayUrl,
    serverUrl: config?.serverUrl,
    tabs: await tabs(),
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return false
  popup(message).then(reply, () => reply({ error: true }))
  return true
})
async function wake() {
  if (!(await chrome.storage.session.get("replaced")).replaced && !socket) await connect()
}
chrome.runtime.onStartup.addListener(wake)
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === "relay") void wake()
})
chrome.alarms.create("relay", { periodInMinutes: 1 })
void wake()
