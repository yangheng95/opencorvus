import releaseVariant from "@jitl/quickjs-singlefile-cjs-release-sync"
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core"
import { transform as transformTypeScript } from "sucrase"
import { parentPort, workerData } from "node:worker_threads"
import {
  type PtcToolDescriptor,
  type RpcResponse,
  type ScriptInput,
  type SandboxOutcome,
  type WorkerMessage,
} from "./run-script-protocol"

const MAX_ACTIVE_TIMERS = 256
const MAX_SANDBOX_MEMORY_BYTES = 64 * 1024 * 1024
const SANDBOX_WASM_MEMORY_PAGES = MAX_SANDBOX_MEMORY_BYTES / (64 * 1024)
const MAX_SANDBOX_STACK_BYTES = 1024 * 1024

const port = parentPort!
const send = (message: WorkerMessage) => port.postMessage(message)
const pendingResponses = new Map<number, { resolve: (payload: string) => void; reject: (error: Error) => void }>()
port.on("message", (response: RpcResponse) => {
  const pending = pendingResponses.get(response.id)
  if (!pending) return
  pendingResponses.delete(response.id)
  if (response.ok) pending.resolve(response.payload)
  else pending.reject(new Error(response.payload))
})
function invokeHost(id: number, tool: string, argsJson: string): Promise<string> {
  return new Promise((resolve, reject) => {
    pendingResponses.set(id, { resolve, reject })
    send({ kind: "rpc", id, tool, argsJson })
  })
}

let quickJSModulePromise: Promise<QuickJSWASMModule> | undefined

function getQuickJSModule(): Promise<QuickJSWASMModule> {
  if (!quickJSModulePromise) {
    // Fixed initial === maximum linear WebAssembly.Memory (64 MiB virtual pages, demand-paged by the OS):
    // 1. Enforces a real hard ceiling against cumulative multi-chunk allocations (since Emscripten lacks malloc_usable_size);
    // 2. Prevents mid-execution memory.grow(), avoiding QuickJS Emscripten GC teardown assertions on growth.
    const boundedVariant = newVariant(releaseVariant, {
      wasmMemory: new WebAssembly.Memory({
        initial: SANDBOX_WASM_MEMORY_PAGES,
        maximum: SANDBOX_WASM_MEMORY_PAGES,
      }),
    })
    quickJSModulePromise = newQuickJSWASMModuleFromVariant(boundedVariant).catch((error) => {
      quickJSModulePromise = undefined
      throw error
    })
  }
  return quickJSModulePromise
}

function compileSandboxUserFunction(userCode: string): string {
  const wrapped = `(async (tools) => {\n${userCode}\n})`
  try {
    return transformTypeScript(wrapped, { transforms: ["typescript"] }).code
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`SyntaxError: ${detail}`)
  }
}

const PURE_MEMORY_WEB_GLOBALS_JS = String.raw`
  (function installWebGlobals(g) {
    const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const B64_LOOKUP = new Int16Array(128).fill(-1);
    for (let i = 0; i < B64_CHARS.length; i++) {
      B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
    }

    if (typeof g.btoa !== "function") {
      g.btoa = function btoa(input) {
        const str = String(input);
        let out = "";
        for (let i = 0; i < str.length; i += 3) {
          const c1 = str.charCodeAt(i);
          const has2 = i + 1 < str.length;
          const has3 = i + 2 < str.length;
          const c2 = has2 ? str.charCodeAt(i + 1) : 0;
          const c3 = has3 ? str.charCodeAt(i + 2) : 0;
          if (c1 > 0xff || c2 > 0xff || c3 > 0xff) {
            throw new Error("InvalidCharacterError: btoa input contains characters outside Latin1 range");
          }
          const triplet = (c1 << 16) | (c2 << 8) | c3;
          out += B64_CHARS[(triplet >> 18) & 0x3f];
          out += B64_CHARS[(triplet >> 12) & 0x3f];
          out += has2 ? B64_CHARS[(triplet >> 6) & 0x3f] : "=";
          out += has3 ? B64_CHARS[triplet & 0x3f] : "=";
        }
        return out;
      };
    }

    if (typeof g.atob !== "function") {
      g.atob = function atob(input) {
        let str = String(input).replace(/[\t\n\f\r ]+/g, "");
        if (str.length % 4 === 0) {
          if (str.endsWith("==")) str = str.slice(0, -2);
          else if (str.endsWith("=")) str = str.slice(0, -1);
        }
        if (str.length % 4 === 1) {
          throw new Error("InvalidCharacterError: invalid base64 string length");
        }
        let out = "";
        let buffer = 0;
        let bits = 0;
        for (let i = 0; i < str.length; i++) {
          const code = str.charCodeAt(i);
          const val = code < 128 ? B64_LOOKUP[code] : -1;
          if (val < 0) {
            throw new Error("InvalidCharacterError: invalid base64 character");
          }
          buffer = (buffer << 6) | val;
          bits += 6;
          if (bits >= 8) {
            bits -= 8;
            out += String.fromCharCode((buffer >> bits) & 0xff);
          }
        }
        return out;
      };
    }

    if (typeof g.TextEncoder !== "function") {
      class TextEncoder {
        get encoding() {
          return "utf-8";
        }
        encode(input = "") {
          const str = String(input);
          const bytes = [];
          for (let i = 0; i < str.length; i++) {
            let cp = str.charCodeAt(i);
            if (cp >= 0xd800 && cp <= 0xdbff) {
              if (i + 1 < str.length) {
                const low = str.charCodeAt(i + 1);
                if (low >= 0xdc00 && low <= 0xdfff) {
                  cp = ((cp - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
                  i++;
                } else {
                  cp = 0xfffd;
                }
              } else {
                cp = 0xfffd;
              }
            } else if (cp >= 0xdc00 && cp <= 0xdfff) {
              cp = 0xfffd;
            }
            if (cp <= 0x7f) {
              bytes.push(cp);
            } else if (cp <= 0x7ff) {
              bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
            } else if (cp <= 0xffff) {
              bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
            } else {
              bytes.push(
                0xf0 | (cp >> 18),
                0x80 | ((cp >> 12) & 0x3f),
                0x80 | ((cp >> 6) & 0x3f),
                0x80 | (cp & 0x3f),
              );
            }
          }
          return new Uint8Array(bytes);
        }
        encodeInto(source, destination) {
          if (!(destination instanceof Uint8Array)) {
            throw new TypeError("TextEncoder.encodeInto destination must be a Uint8Array");
          }
          const str = String(source);
          let read = 0;
          let written = 0;
          while (read < str.length) {
            let cp = str.charCodeAt(read);
            let units = 1;
            if (cp >= 0xd800 && cp <= 0xdbff && read + 1 < str.length) {
              const low = str.charCodeAt(read + 1);
              if (low >= 0xdc00 && low <= 0xdfff) {
                cp = ((cp - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
                units = 2;
              } else {
                cp = 0xfffd;
              }
            } else if (cp >= 0xd800 && cp <= 0xdfff) {
              cp = 0xfffd;
            }
            const needed = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
            if (written + needed > destination.length) break;
            if (needed === 1) {
              destination[written++] = cp;
            } else if (needed === 2) {
              destination[written++] = 0xc0 | (cp >> 6);
              destination[written++] = 0x80 | (cp & 0x3f);
            } else if (needed === 3) {
              destination[written++] = 0xe0 | (cp >> 12);
              destination[written++] = 0x80 | ((cp >> 6) & 0x3f);
              destination[written++] = 0x80 | (cp & 0x3f);
            } else {
              destination[written++] = 0xf0 | (cp >> 18);
              destination[written++] = 0x80 | ((cp >> 12) & 0x3f);
              destination[written++] = 0x80 | ((cp >> 6) & 0x3f);
              destination[written++] = 0x80 | (cp & 0x3f);
            }
            read += units;
          }
          return { read, written };
        }
      }
      g.TextEncoder = TextEncoder;
    }

    if (typeof g.TextDecoder !== "function") {
      class TextDecoder {
        constructor(label = "utf-8", options = {}) {
          const normalized = String(label).trim().toLowerCase();
          if (normalized !== "utf-8" && normalized !== "utf8") {
            throw new RangeError("TextDecoder only supports utf-8 in QuickJS sandbox");
          }
          this._fatal = Boolean(options && options.fatal);
          this._ignoreBOM = Boolean(options && options.ignoreBOM);
        }
        get encoding() {
          return "utf-8";
        }
        get fatal() {
          return this._fatal;
        }
        get ignoreBOM() {
          return this._ignoreBOM;
        }
        decode(input) {
          if (input === undefined) return "";
          let bytes;
          if (input instanceof Uint8Array) {
            bytes = input;
          } else if (input instanceof ArrayBuffer) {
            bytes = new Uint8Array(input);
          } else if (ArrayBuffer.isView(input)) {
            bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
          } else {
            throw new TypeError("TextDecoder.decode input must be an ArrayBuffer or ArrayBufferView");
          }
          let i = 0;
          if (!this._ignoreBOM && bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
            i = 3;
          }
          let out = "";
          const failOrReplace = () => {
            if (this._fatal) throw new TypeError("Invalid UTF-8 byte sequence");
            out += "\ufffd";
          };
          while (i < bytes.length) {
            const b1 = bytes[i++];
            if (b1 <= 0x7f) {
              out += String.fromCharCode(b1);
            } else if (b1 >= 0xc2 && b1 <= 0xdf) {
              if (i >= bytes.length || (bytes[i] & 0xc0) !== 0x80) {
                failOrReplace();
                continue;
              }
              const b2 = bytes[i++];
              out += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
            } else if (b1 >= 0xe0 && b1 <= 0xef) {
              if (i + 1 >= bytes.length) {
                failOrReplace();
                continue;
              }
              const b2 = bytes[i];
              const b3 = bytes[i + 1];
              const invalid =
                (b2 & 0xc0) !== 0x80 ||
                (b3 & 0xc0) !== 0x80 ||
                (b1 === 0xe0 && b2 < 0xa0) ||
                (b1 === 0xed && b2 >= 0xa0);
              if (invalid) {
                failOrReplace();
                continue;
              }
              i += 2;
              out += String.fromCharCode(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
            } else if (b1 >= 0xf0 && b1 <= 0xf4) {
              if (i + 2 >= bytes.length) {
                failOrReplace();
                continue;
              }
              const b2 = bytes[i];
              const b3 = bytes[i + 1];
              const b4 = bytes[i + 2];
              const invalid =
                (b2 & 0xc0) !== 0x80 ||
                (b3 & 0xc0) !== 0x80 ||
                (b4 & 0xc0) !== 0x80 ||
                (b1 === 0xf0 && b2 < 0x90) ||
                (b1 === 0xf4 && b2 >= 0x90);
              if (invalid) {
                failOrReplace();
                continue;
              }
              i += 3;
              const cp = ((b1 & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
              const adj = cp - 0x10000;
              out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
            } else {
              failOrReplace();
            }
          }
          return out;
        }
      }
      g.TextDecoder = TextDecoder;
    }

    function decodeQueryComponent(raw) {
      const plusDecoded = raw.replace(/\+/g, " ");
      try {
        return decodeURIComponent(plusDecoded);
      } catch {
        return plusDecoded;
      }
    }

    function encodeQueryComponent(str) {
      return encodeURIComponent(str)
        .replace(/%20/g, "+")
        .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    }

    if (typeof g.URLSearchParams !== "function") {
      class URLSearchParams {
        constructor(init = "") {
          this._list = [];
          this._onUpdate = null;
          if (typeof init === "string") {
            this._parseFromString(init.startsWith("?") ? init.slice(1) : init);
          } else if (init instanceof URLSearchParams) {
            for (const [k, v] of init._list) this._list.push([k, v]);
          } else if (Array.isArray(init) || (init && typeof init[Symbol.iterator] === "function")) {
            for (const pair of init) {
              if (!pair || typeof pair !== "object" || pair.length !== 2) {
                throw new TypeError("URLSearchParams sequence items must be [name, value] pairs");
              }
              this._list.push([String(pair[0]), String(pair[1])]);
            }
          } else if (init && typeof init === "object") {
            for (const key of Object.keys(init)) {
              this._list.push([String(key), String(init[key])]);
            }
          }
        }
        _parseFromString(query) {
          this._list.length = 0;
          if (!query) return;
          const parts = query.split("&");
          for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (!part) continue;
            const eq = part.indexOf("=");
            if (eq === -1) {
              this._list.push([decodeQueryComponent(part), ""]);
            } else {
              this._list.push([decodeQueryComponent(part.slice(0, eq)), decodeQueryComponent(part.slice(eq + 1))]);
            }
          }
        }
        _notify() {
          if (typeof this._onUpdate === "function") this._onUpdate();
        }
        get size() {
          return this._list.length;
        }
        append(name, value) {
          this._list.push([String(name), String(value)]);
          this._notify();
        }
        delete(name, value) {
          const key = String(name);
          const hasVal = arguments.length > 1 && value !== undefined;
          const targetVal = hasVal ? String(value) : "";
          this._list = this._list.filter(([k, v]) => k !== key || (hasVal && v !== targetVal));
          this._notify();
        }
        get(name) {
          const key = String(name);
          for (let i = 0; i < this._list.length; i++) {
            if (this._list[i][0] === key) return this._list[i][1];
          }
          return null;
        }
        getAll(name) {
          const key = String(name);
          const out = [];
          for (let i = 0; i < this._list.length; i++) {
            if (this._list[i][0] === key) out.push(this._list[i][1]);
          }
          return out;
        }
        has(name, value) {
          const key = String(name);
          const hasVal = arguments.length > 1 && value !== undefined;
          const targetVal = hasVal ? String(value) : "";
          for (let i = 0; i < this._list.length; i++) {
            if (this._list[i][0] === key && (!hasVal || this._list[i][1] === targetVal)) return true;
          }
          return false;
        }
        set(name, value) {
          const key = String(name);
          const val = String(value);
          let updated = false;
          const next = [];
          for (let i = 0; i < this._list.length; i++) {
            if (this._list[i][0] === key) {
              if (!updated) {
                next.push([key, val]);
                updated = true;
              }
            } else {
              next.push(this._list[i]);
            }
          }
          if (!updated) next.push([key, val]);
          this._list = next;
          this._notify();
        }
        sort() {
          this._list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
          this._notify();
        }
        toString() {
          return this._list.map(([k, v]) => encodeQueryComponent(k) + "=" + encodeQueryComponent(v)).join("&");
        }
        *entries() {
          for (let i = 0; i < this._list.length; i++) {
            yield [this._list[i][0], this._list[i][1]];
          }
        }
        *keys() {
          for (let i = 0; i < this._list.length; i++) yield this._list[i][0];
        }
        *values() {
          for (let i = 0; i < this._list.length; i++) yield this._list[i][1];
        }
        forEach(callback, thisArg) {
          for (let i = 0; i < this._list.length; i++) {
            callback.call(thisArg, this._list[i][1], this._list[i][0], this);
          }
        }
        [Symbol.iterator]() {
          return this.entries();
        }
      }
      g.URLSearchParams = URLSearchParams;
    }

    if (typeof g.URL !== "function") {
      const DEFAULT_PORTS = { "http:": "80", "https:": "443", "ws:": "80", "wss:": "443", "ftp:": "21" };
      const SPECIAL_SCHEMES = new Set(["http:", "https:", "ws:", "wss:", "ftp:", "file:"]);

      function normalizeUrlPath(rawPath) {
        if (!rawPath) return "/";
        const leadingSlash = rawPath.startsWith("/");
        const trailingSlash = rawPath.length > 1 && rawPath.endsWith("/");
        const parts = rawPath.split("/");
        const stack = [];
        for (let i = 0; i < parts.length; i++) {
          const seg = parts[i];
          if (!seg || seg === ".") continue;
          if (seg === "..") {
            stack.pop();
            if (i === parts.length - 1) {
              return (leadingSlash ? "/" : "") + stack.join("/") + (stack.length > 0 ? "/" : "");
            }
          } else {
            stack.push(seg);
          }
        }
        let joined = (leadingSlash ? "/" : "") + stack.join("/");
        if (trailingSlash && !joined.endsWith("/")) joined += "/";
        return joined || "/";
      }

      function parseAbsoluteUrl(raw) {
        const str = String(raw).trim();
        const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(.*)$/.exec(str);
        if (!schemeMatch) throw new TypeError("Invalid URL: " + raw);
        const protocol = schemeMatch[1].toLowerCase();
        let rest = schemeMatch[2];
        let hash = "";
        const hashIdx = rest.indexOf("#");
        if (hashIdx !== -1) {
          hash = rest.slice(hashIdx);
          rest = rest.slice(0, hashIdx);
        }
        let search = "";
        const qIdx = rest.indexOf("?");
        if (qIdx !== -1) {
          search = rest.slice(qIdx);
          rest = rest.slice(0, qIdx);
        }
        const hasAuthority = rest.startsWith("//") || SPECIAL_SCHEMES.has(protocol);
        let username = "";
        let password = "";
        let hostname = "";
        let port = "";
        let pathname = "";
        if (hasAuthority) {
          if (rest.startsWith("//")) rest = rest.slice(2);
          else if (rest.startsWith("/")) rest = rest.replace(/^\/+/, "");
          const slashIdx = rest.indexOf("/");
          const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
          const rawPath = slashIdx === -1 ? "/" : rest.slice(slashIdx);
          if (protocol !== "file:" && !authority) throw new TypeError("Invalid URL authority: " + raw);
          let hostPort = authority;
          const atIdx = authority.lastIndexOf("@");
          if (atIdx !== -1) {
            const userInfo = authority.slice(0, atIdx);
            hostPort = authority.slice(atIdx + 1);
            const colonIdx = userInfo.indexOf(":");
            if (colonIdx === -1) {
              username = userInfo;
            } else {
              username = userInfo.slice(0, colonIdx);
              password = userInfo.slice(colonIdx + 1);
            }
          }
          if (hostPort.startsWith("[")) {
            const closeBracket = hostPort.indexOf("]");
            if (closeBracket === -1) throw new TypeError("Invalid IPv6 URL host: " + raw);
            hostname = hostPort.slice(0, closeBracket + 1).toLowerCase();
            const after = hostPort.slice(closeBracket + 1);
            if (after.startsWith(":")) port = after.slice(1);
            else if (after) throw new TypeError("Invalid URL port: " + raw);
          } else {
            const colonIdx = hostPort.indexOf(":");
            if (colonIdx === -1) {
              hostname = hostPort.toLowerCase();
            } else {
              hostname = hostPort.slice(0, colonIdx).toLowerCase();
              port = hostPort.slice(colonIdx + 1);
            }
          }
          if (port) {
            if (!/^\d+$/.test(port) || Number(port) > 65535) throw new TypeError("Invalid URL port: " + raw);
            if (DEFAULT_PORTS[protocol] === port) port = "";
          }
          pathname = normalizeUrlPath(rawPath);
        } else {
          pathname = rest;
        }
        return { protocol, hasAuthority, username, password, hostname, port, pathname, search, hash };
      }

      class URL {
        constructor(input, base) {
          const raw = String(input).trim();
          let parsed;
          if (base !== undefined) {
            const baseUrl = base instanceof URL ? base : new URL(String(base));
            if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
              parsed = parseAbsoluteUrl(raw);
            } else if (raw.startsWith("//")) {
              parsed = parseAbsoluteUrl(baseUrl.protocol + raw);
            } else if (raw.startsWith("/")) {
              parsed = parseAbsoluteUrl(baseUrl.protocol + "//" + baseUrl._authorityString() + raw);
            } else if (raw.startsWith("?")) {
              parsed = parseAbsoluteUrl(
                baseUrl.protocol + "//" + baseUrl._authorityString() + baseUrl.pathname + raw,
              );
            } else if (raw.startsWith("#")) {
              parsed = parseAbsoluteUrl(
                baseUrl.protocol + "//" + baseUrl._authorityString() + baseUrl.pathname + baseUrl.search + raw,
              );
            } else {
              const lastSlash = baseUrl.pathname.lastIndexOf("/");
              const dir = lastSlash === -1 ? "/" : baseUrl.pathname.slice(0, lastSlash + 1);
              parsed = parseAbsoluteUrl(baseUrl.protocol + "//" + baseUrl._authorityString() + dir + raw);
            }
          } else {
            parsed = parseAbsoluteUrl(raw);
          }
          this._protocol = parsed.protocol;
          this._hasAuthority = parsed.hasAuthority;
          this._username = parsed.username;
          this._password = parsed.password;
          this._hostname = parsed.hostname;
          this._port = parsed.port;
          this._pathname = parsed.pathname;
          this._hash = parsed.hash === "#" ? "" : parsed.hash;
          this._updatingSearch = false;
          this._searchParams = new g.URLSearchParams(parsed.search);
          this._search = parsed.search === "?" ? "" : parsed.search;
          this._searchParams._onUpdate = () => {
            if (this._updatingSearch) return;
            const serialized = this._searchParams.toString();
            this._search = serialized ? "?" + serialized : "";
          };
        }
        static canParse(input, base) {
          try {
            new URL(input, base);
            return true;
          } catch {
            return false;
          }
        }
        _authorityString() {
          const auth = this._username
            ? this._username + (this._password ? ":" + this._password : "") + "@"
            : "";
          return auth + this.host;
        }
        get protocol() {
          return this._protocol;
        }
        set protocol(val) {
          const next = String(val).trim().toLowerCase();
          this._protocol = next.endsWith(":") ? next : next + ":";
        }
        get username() {
          return this._username;
        }
        set username(val) {
          this._username = String(val);
        }
        get password() {
          return this._password;
        }
        set password(val) {
          this._password = String(val);
        }
        get hostname() {
          return this._hostname;
        }
        set hostname(val) {
          this._hostname = String(val).toLowerCase();
        }
        get port() {
          return this._port;
        }
        set port(val) {
          const s = String(val);
          this._port = DEFAULT_PORTS[this._protocol] === s ? "" : s;
        }
        get host() {
          return this._port ? this._hostname + ":" + this._port : this._hostname;
        }
        set host(val) {
          const s = String(val);
          const idx = s.lastIndexOf(":");
          if (idx !== -1 && !s.endsWith("]")) {
            this.hostname = s.slice(0, idx);
            this.port = s.slice(idx + 1);
          } else {
            this.hostname = s;
            this._port = "";
          }
        }
        get origin() {
          if (this._protocol === "http:" || this._protocol === "https:" || this._protocol === "ws:" || this._protocol === "wss:" || this._protocol === "ftp:") {
            return this._protocol + "//" + this.host;
          }
          return "null";
        }
        get pathname() {
          return this._pathname;
        }
        set pathname(val) {
          const s = String(val);
          this._pathname = this._hasAuthority ? normalizeUrlPath(s.startsWith("/") ? s : "/" + s) : s;
        }
        get search() {
          return this._search;
        }
        set search(val) {
          const s = String(val);
          if (!s || s === "?") {
            this._search = "";
            this._updatingSearch = true;
            this._searchParams._parseFromString("");
            this._updatingSearch = false;
          } else {
            const raw = s.startsWith("?") ? s.slice(1) : s;
            this._updatingSearch = true;
            this._searchParams._parseFromString(raw);
            this._updatingSearch = false;
            const normalized = this._searchParams.toString();
            this._search = normalized ? "?" + normalized : "?" + raw;
          }
        }
        get searchParams() {
          return this._searchParams;
        }
        get hash() {
          return this._hash;
        }
        set hash(val) {
          const s = String(val);
          if (!s || s === "#") this._hash = "";
          else this._hash = s.startsWith("#") ? s : "#" + s;
        }
        get href() {
          const prefix = this._hasAuthority ? this._protocol + "//" + this._authorityString() : this._protocol;
          return prefix + this._pathname + this._search + this._hash;
        }
        set href(val) {
          const next = new URL(val);
          this._protocol = next._protocol;
          this._hasAuthority = next._hasAuthority;
          this._username = next._username;
          this._password = next._password;
          this._hostname = next._hostname;
          this._port = next._port;
          this._pathname = next._pathname;
          this._search = next._search;
          this._hash = next._hash;
          this._updatingSearch = true;
          this._searchParams._parseFromString(next._search.startsWith("?") ? next._search.slice(1) : next._search);
          this._updatingSearch = false;
        }
        toString() {
          return this.href;
        }
        toJSON() {
          return this.href;
        }
      }
      g.URL = URL;
    }
  })(globalThis);
`

function buildSandboxBootstrapJs(availableTools: readonly PtcToolDescriptor[]): string {
  const descriptors = availableTools.map((entry) => ({
    name: String(entry.name),
    source: entry.source,
    writable: Boolean(entry.writable),
    description: typeof entry.description === "string" ? entry.description : "",
    inputSchema: entry.inputSchema ?? null,
  }))
  return `
(function(__host) {
${PURE_MEMORY_WEB_GLOBALS_JS}
  function __deepFreeze(obj) {
    if (!obj || typeof obj !== "object" || Object.isFrozen(obj)) return obj;
    Object.freeze(obj);
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      __deepFreeze(obj[keys[i]]);
    }
    return obj;
  }

  function __formatArg(value) {
    if (typeof value === "string") return value;
    if (value instanceof Error) {
      const header = (value.name || "Error") + (value.message ? ": " + value.message : "");
      return value.stack ? (value.stack.startsWith(header) ? value.stack : header + "\\n" + value.stack) : header;
    }
    if (typeof value === "object" && value !== null) {
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    return String(value);
  }

  function __formatArgs(args) {
    const out = [];
    for (let i = 0; i < args.length; i++) out.push(__formatArg(args[i]));
    return out.join(" ");
  }

  function __formatError(err) {
    if (err instanceof Error) {
      const name = err.name || "Error";
      const msg = err.message || "";
      const header = msg ? name + ": " + msg : name;
      const stack = typeof err.stack === "string" ? err.stack.trimEnd() : "";
      if (!stack) return header;
      return stack.startsWith(header) ? stack : header + "\\n" + stack;
    }
    return String(err);
  }

  globalThis.console = Object.freeze({
    log: (...args) => __host.logStdout(__formatArgs(args)),
    info: (...args) => __host.logStdout(__formatArgs(args)),
    debug: (...args) => __host.logStdout(__formatArgs(args)),
    warn: (...args) => __host.logStderr(__formatArgs(args)),
    error: (...args) => __host.logStderr(__formatArgs(args)),
  });

  let __nextTimerId = 1;
  const __timers = new Map();

  globalThis.setTimeout = function setTimeout(callback, delayMs) {
    if (typeof callback !== "function") {
      throw new TypeError("setTimeout callback must be a function");
    }
    const id = __nextTimerId++;
    __timers.set(id, callback);
    try {
      __host.scheduleTimer(id, Number(delayMs) || 0);
    } catch (err) {
      __timers.delete(id);
      throw err;
    }
    return id;
  };

  globalThis.clearTimeout = function clearTimeout(id) {
    const numeric = Number(id);
    if (!Number.isFinite(numeric)) return;
    __timers.delete(numeric);
    __host.cancelTimer(numeric);
  };

  let __nextRpcId = 1;
  const __pendingRpcs = new Map();

  function __callTool(name, args) {
    return new Promise((resolve, reject) => {
      if (typeof name !== "string" || name.length === 0) {
        reject(new TypeError("Tool name must be a non-empty string"));
        return;
      }
      let argsJson;
      try {
        argsJson = JSON.stringify(args === undefined ? {} : args);
      } catch (err) {
        reject(new Error("Tool '" + name + "' arguments must be JSON-serializable: " + __formatError(err)));
        return;
      }
      if (argsJson === undefined) {
        argsJson = "{}";
      }
      const id = __nextRpcId++;
      __pendingRpcs.set(id, { resolve, reject });
      __host.startRpc(id, name, argsJson);
    });
  }

  const __rawDescriptors = ${JSON.stringify(descriptors)};
  const __availableDescriptors = Object.freeze(
    __rawDescriptors.map((entry) => Object.freeze({ name: entry.name, source: entry.source }))
  );
  const __fullDescriptors = __deepFreeze(
    __rawDescriptors.map((entry) => ({
      name: entry.name,
      source: entry.source,
      writable: Boolean(entry.writable),
      description: entry.description || "",
      inputSchema: entry.inputSchema || null,
    }))
  );
  const __descriptorByName = new Map();
  for (let i = 0; i < __fullDescriptors.length; i++) {
    __descriptorByName.set(__fullDescriptors[i].name, __fullDescriptors[i]);
  }

  const __RESERVED_TOOL_HELPERS = new Set(["call", "available", "schema", "describe"]);
  const __toolsObj = {};
  for (let i = 0; i < __availableDescriptors.length; i++) {
    const toolName = __availableDescriptors[i].name;
    if (__RESERVED_TOOL_HELPERS.has(toolName)) continue;
    __toolsObj[toolName] = (args) => __callTool(toolName, args);
  }
  Object.defineProperty(__toolsObj, "call", {
    value: (name, args) => __callTool(String(name), args),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(__toolsObj, "available", {
    value: () => __availableDescriptors,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(__toolsObj, "describe", {
    value: (name) => {
      if (name === undefined) return __fullDescriptors;
      return __descriptorByName.get(String(name)) || null;
    },
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(__toolsObj, "schema", {
    value: (name) => {
      const found = __descriptorByName.get(String(name));
      return found ? found.inputSchema : null;
    },
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.freeze(__toolsObj);
  const tools = new Proxy(__toolsObj, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === "string" && prop !== "then") {
        return (args) => __callTool(prop, args);
      }
      return undefined;
    },
  });

  function settleRpc(id, ok, payload) {
    const entry = __pendingRpcs.get(id);
    if (!entry) return;
    __pendingRpcs.delete(id);
    if (ok) {
      try {
        const result = JSON.parse(payload);
        if (Array.isArray(result.textRanges)) {
          const { output, textRanges } = result;
          delete result.textRanges;
          // Keep the ordinary receipt small when a script returns it directly.
          // Strip one producer prefix per LF, preserving user whitespace and digits.
          let pages;
          Object.defineProperty(result, "textPages", {
            get() {
              return pages ??= textRanges.map(range => range &&
                output.slice(range[0], range[1]).replace(/(^|\\n)\\d+: /g, "$1"));
            }
          });
        }
        entry.resolve(result);
      } catch (err) {
        entry.reject(new Error("Failed to decode host tool response: " + __formatError(err)));
      }
      return;
    }
    entry.reject(new Error(payload));
  }

  function fireTimer(id) {
    const callback = __timers.get(id);
    if (!callback) return;
    __timers.delete(id);
    callback();
  }

  function runUserFn(userFn) {
    const promise = Promise.resolve().then(() => userFn(tools));
    promise.then(
      (value) => {
        if (value === undefined) {
          __host.resolveEmpty();
          return;
        }
        let serialized;
        try {
          serialized = JSON.stringify(value);
        } catch (err) {
          __host.unserializable(__formatError(err));
          return;
        }
        if (serialized === undefined) {
          __host.unserializable("Return value of type '" + typeof value + "' is not JSON-serializable");
          return;
        }
        __host.resolveJson(serialized);
      },
      (err) => {
        __host.reject(err);
      },
    );
    return promise;
  }

  return { settleRpc, fireTimer, runUserFn };
})
`
}

function formatQuickJSErrorHandle(vm: QuickJSContext, errorHandle: QuickJSHandle): string {
  // Temporarily lift memory limit before formatting an exception so OOM errors can be read cleanly.
  vm.runtime.setMemoryLimit(-1)
  const dumped = vm.dump(errorHandle)
  if (dumped && typeof dumped === "object") {
    const record = dumped as { name?: unknown; message?: unknown; stack?: unknown }
    const name = typeof record.name === "string" && record.name ? record.name : "Error"
    const message = typeof record.message === "string" ? record.message : ""
    const header = message ? `${name}: ${message}` : name
    const stack = typeof record.stack === "string" ? record.stack.trimEnd() : ""
    if (!stack) return header
    return stack.startsWith(header) ? stack : `${header}\n${stack}`
  }
  return String(dumped)
}

function dumpQuickJSError(vm: QuickJSContext, errorHandle: QuickJSHandle): string {
  try {
    return formatQuickJSErrorHandle(vm, errorHandle)
  } finally {
    errorHandle.dispose()
  }
}

async function executeSandbox(input: ScriptInput): Promise<SandboxOutcome> {
  const compiledUserFn = compileSandboxUserFunction(input.code)
  const QuickJS = await getQuickJSModule()

  let timedOut = false
  let disposed = false
  let settled = false
  const deadlineAt = input.deadlineAt

  const pendingHostRpcs = new Set<Promise<void>>()
  const activeTimers = new Map<number, ReturnType<typeof setTimeout>>()

  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(MAX_SANDBOX_MEMORY_BYTES)
  runtime.setMaxStackSize(MAX_SANDBOX_STACK_BYTES)
  runtime.setInterruptHandler(() => {
    if (timedOut || Date.now() >= deadlineAt) {
      timedOut = true
      return true
    }
    return false
  })

  const vm = runtime.newContext()
  let settleRpcHandle: QuickJSHandle | undefined
  let fireTimerHandle: QuickJSHandle | undefined
  let runUserFnHandle: QuickJSHandle | undefined
  let userPromiseHandle: QuickJSHandle | undefined

  let resolveOutcome!: (outcome: SandboxOutcome) => void
  const outcomePromise = new Promise<SandboxOutcome>((resolve) => {
    resolveOutcome = resolve
  })

  const finish = (outcome: SandboxOutcome) => {
    if (settled) return
    settled = true
    resolveOutcome(outcome)
  }

  const settleFromErrorDetail = (detail: string) => {
    if (timedOut || Date.now() >= deadlineAt) {
      timedOut = true
      finish({ kind: "timeout" })
      return
    }
    finish({ kind: "script_error", message: detail })
  }

  const handleVmError = (errorHandle: QuickJSHandle) => {
    settleFromErrorDetail(dumpQuickJSError(vm, errorHandle))
  }

  const checkIdleDeadlock = () => {
    if (settled || disposed) return
    if (pendingHostRpcs.size === 0 && activeTimers.size === 0 && !runtime.hasPendingJob()) {
      if (userPromiseHandle) {
        runtime.setMemoryLimit(-1)
        const promiseState = vm.getPromiseState(userPromiseHandle)
        if (promiseState.type === "rejected") {
          handleVmError(promiseState.error)
          return
        }
        if (promiseState.type === "fulfilled") {
          const valueHandle = promiseState.value
          try {
            if (vm.typeof(valueHandle) === "undefined") {
              finish({ kind: "empty" })
            } else {
              const dumped = vm.dump(valueHandle)
              const serialized = JSON.stringify(dumped)
              if (serialized === undefined) {
                finish({
                  kind: "unserializable",
                  detail: `Return value of type '${typeof dumped}' is not JSON-serializable`,
                })
              } else {
                finish({ kind: "json", raw: serialized })
              }
            }
          } catch (error) {
            finish({
              kind: "unserializable",
              detail: error instanceof Error ? error.message : String(error),
            })
          } finally {
            valueHandle.dispose()
          }
          return
        }
      }
      finish({
        kind: "unserializable",
        detail: "PTC script exited without settling a result promise",
      })
    }
  }

  const drainJobs = () => {
    while (!disposed && !settled) {
      const jobResult = runtime.executePendingJobs(1)
      if (jobResult.error) {
        handleVmError(jobResult.error)
        return
      }
      if (jobResult.value <= 0) break
    }
    checkIdleDeadlock()
  }

  const sendRpcSettlement = (id: number, ok: boolean, payload: string) => {
    if (disposed || settled || !settleRpcHandle) return
    const idHandle = vm.newNumber(id)
    const okHandle = ok ? vm.true : vm.false
    const payloadHandle = vm.newString(payload)
    const callRes = vm.callFunction(settleRpcHandle, vm.undefined, idHandle, okHandle, payloadHandle)
    idHandle.dispose()
    payloadHandle.dispose()
    if (callRes.error) {
      handleVmError(callRes.error)
      return
    }
    callRes.value.dispose()
    drainJobs()
  }

  const masterTimer = setTimeout(
    () => {
      timedOut = true
      finish({ kind: "timeout" })
    },
    Math.max(0, deadlineAt - Date.now()),
  )

  try {
    {
      const hostBridge = vm.newObject()
      const bindHostFn = (name: string, fn: (...args: QuickJSHandle[]) => QuickJSHandle | void) => {
        const handle = vm.newFunction(name, fn)
        vm.setProp(hostBridge, name, handle)
        handle.dispose()
      }

      bindHostFn("logStdout", (textHandle) => {
        send({ kind: "stdout", text: vm.getString(textHandle) })
      })
      bindHostFn("logStderr", (textHandle) => {
        send({ kind: "stderr", text: vm.getString(textHandle) })
      })
      bindHostFn("resolveEmpty", () => {
        finish({ kind: "empty" })
      })
      bindHostFn("resolveJson", (rawHandle) => {
        finish({ kind: "json", raw: vm.getString(rawHandle) })
      })
      bindHostFn("unserializable", (detailHandle) => {
        finish({ kind: "unserializable", detail: vm.getString(detailHandle) })
      })
      bindHostFn("reject", (errHandle) => {
        settleFromErrorDetail(formatQuickJSErrorHandle(vm, errHandle))
      })
      bindHostFn("scheduleTimer", (idHandle, delayHandle) => {
        const id = vm.getNumber(idHandle)
        const rawDelay = vm.getNumber(delayHandle)
        if (activeTimers.size >= MAX_ACTIVE_TIMERS) {
          throw new Error(`PTC exceeded max concurrent timers (${MAX_ACTIVE_TIMERS})`)
        }
        const clampedDelay = Number.isFinite(rawDelay) ? Math.max(0, Math.min(rawDelay, 2_147_483_647)) : 0
        const timer = setTimeout(() => {
          activeTimers.delete(id)
          if (disposed || settled || !fireTimerHandle) return
          const numHandle = vm.newNumber(id)
          const fireRes = vm.callFunction(fireTimerHandle, vm.undefined, numHandle)
          numHandle.dispose()
          if (fireRes.error) {
            handleVmError(fireRes.error)
            return
          }
          fireRes.value.dispose()
          drainJobs()
        }, clampedDelay)
        activeTimers.set(id, timer)
      })
      bindHostFn("cancelTimer", (idHandle) => {
        const id = vm.getNumber(idHandle)
        const existing = activeTimers.get(id)
        if (existing) {
          clearTimeout(existing)
          activeTimers.delete(id)
        }
      })
      bindHostFn("startRpc", (idHandle, toolHandle, argsJsonHandle) => {
        const id = vm.getNumber(idHandle)
        const toolName = vm.getString(toolHandle)
        const argsJson = vm.getString(argsJsonHandle)
        const rpcPromise = invokeHost(id, toolName, argsJson)
          .then((result) => {
            pendingHostRpcs.delete(rpcPromise)
            sendRpcSettlement(id, true, result)
          })
          .catch((error) => {
            pendingHostRpcs.delete(rpcPromise)
            sendRpcSettlement(id, false, error instanceof Error ? error.message : String(error))
          })
          .finally(() => {
            pendingHostRpcs.delete(rpcPromise)
          })
        pendingHostRpcs.add(rpcPromise)
      })

      const bootstrapEval = vm.evalCode(buildSandboxBootstrapJs(input.availableTools), "sandbox-bootstrap.js")
      if (bootstrapEval.error) {
        hostBridge.dispose()
        handleVmError(bootstrapEval.error)
      } else {
        const bootstrapFn = bootstrapEval.value
        const initRes = vm.callFunction(bootstrapFn, vm.undefined, hostBridge)
        bootstrapFn.dispose()
        hostBridge.dispose()

        if (initRes.error) {
          handleVmError(initRes.error)
        } else {
          const bridgeObj = initRes.value
          settleRpcHandle = vm.getProp(bridgeObj, "settleRpc")
          fireTimerHandle = vm.getProp(bridgeObj, "fireTimer")
          runUserFnHandle = vm.getProp(bridgeObj, "runUserFn")
          bridgeObj.dispose()

          const userEval = vm.evalCode(compiledUserFn, "run_script.js")
          if (userEval.error) {
            handleVmError(userEval.error)
          } else {
            const userFnHandle = userEval.value
            if (vm.typeof(userFnHandle) !== "function") {
              userFnHandle.dispose()
              finish({
                kind: "script_error",
                message: "SyntaxError: script body did not compile to an executable function",
              })
            } else {
              const startRes = vm.callFunction(runUserFnHandle, vm.undefined, userFnHandle)
              userFnHandle.dispose()
              if (startRes.error) {
                handleVmError(startRes.error)
              } else {
                userPromiseHandle = startRes.value
                drainJobs()
              }
            }
          }
        }
      }
    }

    return await outcomePromise
  } finally {
    disposed = true
    clearTimeout(masterTimer)
    for (const timer of activeTimers.values()) clearTimeout(timer)
    activeTimers.clear()
    // Lift memory cap before GC/teardown so QuickJS never aborts freeing cycles after OOM.
    runtime.setMemoryLimit(-1)
    runtime.removeInterruptHandler()
    userPromiseHandle?.dispose()
    settleRpcHandle?.dispose()
    fireTimerHandle?.dispose()
    runUserFnHandle?.dispose()
    vm.dispose()
    runtime.dispose()
    if (pendingHostRpcs.size > 0) {
      await Promise.allSettled([...pendingHostRpcs])
    }
  }
}

try {
  send({ kind: "outcome", outcome: await executeSandbox(workerData as ScriptInput) })
} catch (error) {
  send({
    kind: "outcome",
    outcome: { kind: "script_error", message: error instanceof Error ? error.message : String(error) },
  })
} finally {
  port.close()
}
