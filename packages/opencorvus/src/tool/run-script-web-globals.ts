export const PURE_MEMORY_WEB_GLOBALS_JS = String.raw`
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
          this._pending = new Uint8Array(0);
          this._bomSeen = false;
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
        decode(input, options = {}) {
          const stream = Boolean(options && options.stream);
          let chunk;
          if (input === undefined) {
            chunk = new Uint8Array(0);
          } else if (input instanceof Uint8Array) {
            chunk = input;
          } else if (input instanceof ArrayBuffer) {
            chunk = new Uint8Array(input);
          } else if (ArrayBuffer.isView(input)) {
            chunk = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
          } else {
            throw new TypeError("TextDecoder.decode input must be an ArrayBuffer or ArrayBufferView");
          }
          let bytes;
          if (this._pending.length > 0) {
            bytes = new Uint8Array(this._pending.length + chunk.length);
            bytes.set(this._pending, 0);
            bytes.set(chunk, this._pending.length);
            this._pending = new Uint8Array(0);
          } else {
            bytes = chunk;
          }
          let i = 0;
          if (!this._ignoreBOM && !this._bomSeen) {
            if (stream && bytes.length > 0 && bytes.length < 3) {
              const bom = [0xef, 0xbb, 0xbf];
              let prefixMatch = true;
              for (let k = 0; k < bytes.length; k++) {
                if (bytes[k] !== bom[k]) {
                  prefixMatch = false;
                  break;
                }
              }
              if (prefixMatch) {
                this._pending = bytes.slice();
                return "";
              }
            }
            if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
              i = 3;
            }
            if (bytes.length > 0) this._bomSeen = true;
          }
          let out = "";
          const failOrReplace = () => {
            if (this._fatal) throw new TypeError("Invalid UTF-8 byte sequence");
            out += "\ufffd";
          };
          while (i < bytes.length) {
            const start = i;
            const b1 = bytes[i++];
            if (b1 <= 0x7f) {
              out += String.fromCharCode(b1);
            } else if (b1 >= 0xc2 && b1 <= 0xdf) {
              if (i >= bytes.length) {
                if (stream) {
                  this._pending = bytes.slice(start);
                  break;
                }
                failOrReplace();
                continue;
              }
              if ((bytes[i] & 0xc0) !== 0x80) {
                failOrReplace();
                continue;
              }
              const b2 = bytes[i++];
              out += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
            } else if (b1 >= 0xe0 && b1 <= 0xef) {
              if (i < bytes.length) {
                const b2 = bytes[i];
                if ((b2 & 0xc0) !== 0x80 || (b1 === 0xe0 && b2 < 0xa0) || (b1 === 0xed && b2 >= 0xa0)) {
                  failOrReplace();
                  continue;
                }
              }
              if (i + 1 >= bytes.length) {
                if (stream) {
                  this._pending = bytes.slice(start);
                  break;
                }
                failOrReplace();
                continue;
              }
              const b2 = bytes[i];
              const b3 = bytes[i + 1];
              if ((b3 & 0xc0) !== 0x80) {
                failOrReplace();
                continue;
              }
              i += 2;
              out += String.fromCharCode(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
            } else if (b1 >= 0xf0 && b1 <= 0xf4) {
              if (i < bytes.length) {
                const b2 = bytes[i];
                if ((b2 & 0xc0) !== 0x80 || (b1 === 0xf0 && b2 < 0x90) || (b1 === 0xf4 && b2 >= 0x90)) {
                  failOrReplace();
                  continue;
                }
              }
              if (i + 1 < bytes.length && (bytes[i + 1] & 0xc0) !== 0x80) {
                failOrReplace();
                continue;
              }
              if (i + 2 >= bytes.length) {
                if (stream) {
                  this._pending = bytes.slice(start);
                  break;
                }
                failOrReplace();
                continue;
              }
              const b2 = bytes[i];
              const b3 = bytes[i + 1];
              const b4 = bytes[i + 2];
              if ((b4 & 0xc0) !== 0x80) {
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
          if (!stream) {
            this._pending = new Uint8Array(0);
            this._bomSeen = false;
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
