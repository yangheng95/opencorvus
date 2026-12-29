import type { PtcToolDescriptor, PtcUnavailableToolDescriptor } from "./run-script-protocol"
import { PURE_MEMORY_WEB_GLOBALS_JS } from "./run-script-web-globals"

export function buildSandboxBootstrapJs(
  availableTools: readonly PtcToolDescriptor[],
  unavailableTools: readonly PtcUnavailableToolDescriptor[],
): string {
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
      const stack = typeof value.stack === "string" ? value.stack : "";
      if (!stack) return header;
      return stack.startsWith(header) ? stack : header + "\\n" + stack;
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

  function rejectScript(err) {
    // Preserve native error handles for stack and out-of-memory reporting.
    __host.reject(err instanceof Error ? err : __formatArg(err));
  }

  const __NativePromise = globalThis.Promise;
  const __nativeThen = __NativePromise.prototype.then;
  const __unhandledRejections = new Map();
  const __observedPromises = new WeakSet();
  let __internalPromiseTrack = false;

  class TrackedPromise extends __NativePromise {
    constructor(executor) {
      super(executor);
      if (__internalPromiseTrack) return;
      __internalPromiseTrack = true;
      try {
        __nativeThen.call(this, undefined, (reason) => {
          if (!__observedPromises.has(this)) {
            __unhandledRejections.set(this, reason);
          }
        });
      } finally {
        __internalPromiseTrack = false;
      }
    }

    then(onFulfilled, onRejected) {
      if (!__internalPromiseTrack) {
        __observedPromises.add(this);
        __unhandledRejections.delete(this);
      }
      return super.then(onFulfilled, onRejected);
    }
  }

  function __ptcTrackPromise(value) {
    if (value instanceof TrackedPromise) return value;
    return new TrackedPromise((resolve, reject) => {
      __nativeThen.call(__NativePromise.resolve(value), resolve, reject);
    });
  }

  function __ptcTrackAsync(fn) {
    return function(...args) {
      return __ptcTrackPromise(fn.apply(this, args));
    };
  }

  globalThis.Promise = TrackedPromise;
  Object.defineProperty(globalThis, "__ptcTrackPromise", {
    value: __ptcTrackPromise,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(globalThis, "__ptcTrackAsync", {
    value: __ptcTrackAsync,
    enumerable: false,
    writable: false,
    configurable: false,
  });

  function takeUnhandledRejection() {
    for (const [promise, reason] of __unhandledRejections) {
      __unhandledRejections.delete(promise);
      return { found: true, reason: reason instanceof Error ? reason : __formatArg(reason) };
    }
    return { found: false };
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

  function __callTool(name, ...supplied) {
    return new Promise((resolve, reject) => {
      if (typeof name !== "string" || name.length === 0) {
        reject(new TypeError("Tool name must be a non-empty string"));
        return;
      }
      let argsJson;
      try {
        argsJson = JSON.stringify(supplied.length ? supplied[0] : {});
      } catch (err) {
        reject(new Error("Tool '" + name + "' arguments must be JSON-serializable: " + __formatArg(err)));
        return;
      }
      if (argsJson === undefined) {
        reject(new TypeError("Tool '" + name + "' arguments must be JSON-serializable"));
        return;
      }
      const id = __nextRpcId++;
      __pendingRpcs.set(id, { resolve, reject });
      try {
        __host.startRpc(id, name, argsJson);
      } catch (error) {
        __pendingRpcs.delete(id);
        reject(error);
      }
    });
  }

  const __fullDescriptors = __deepFreeze(${JSON.stringify(descriptors)});
  const __unavailableDescriptors = __deepFreeze(${JSON.stringify(unavailableTools)});
  const __availableDescriptors = Object.freeze(
    __fullDescriptors.map(({ name, source }) => Object.freeze({ name, source }))
  );
  const __descriptorByName = new Map();
  const available = () => __availableDescriptors;
  // Promise resolution and JSON serialization inspect these properties implicitly.
  // A tool with the same name remains available through tools.call(name, args).
  const __toolsObj = Object.defineProperties({}, {
    then: { value: undefined },
    toJSON: { value: available },
    available: { value: available },
    unavailable: { value: () => __unavailableDescriptors },
    call: { value: (name, ...args) => __callTool(String(name), ...args) },
    describe: { value: (name) => name === undefined ? __fullDescriptors : __descriptorByName.get(String(name)) ?? null },
    schema: { value: (name) => __descriptorByName.get(String(name))?.inputSchema ?? null },
  });
  for (const descriptor of __fullDescriptors) {
    const name = descriptor.name;
    __descriptorByName.set(name, descriptor);
    if (Object.hasOwn(__toolsObj, name)) continue;
    Object.defineProperty(__toolsObj, name, { enumerable: true, value: (...args) => __callTool(name, ...args) });
  }
  Object.freeze(__toolsObj);
  const tools = new Proxy(__toolsObj, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === "string") {
        return (...args) => __callTool(prop, ...args);
      }
      return undefined;
    },
  });

  function settleRpc(id, ok, payload, errorName) {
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
        entry.reject(new Error("Failed to decode host tool response: " + __formatArg(err)));
      }
      return;
    }
    const rpcErr = new Error(payload);
    if (typeof errorName === "string" && errorName) rpcErr.name = errorName;
    rpcErr.__ptcHostRpcId = id;
    entry.reject(rpcErr);
  }

  function fireTimer(id) {
    const callback = __timers.get(id);
    if (!callback) return;
    __timers.delete(id);
    try {
      callback();
    } catch (err) {
      rejectScript(err);
    }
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
          __host.unserializable(__formatArg(err));
          return;
        }
        if (serialized === undefined) {
          __host.unserializable("Return value of type '" + typeof value + "' is not JSON-serializable");
          return;
        }
        __host.resolveJson(serialized);
      },
      rejectScript,
    );
    return promise;
  }

  return { settleRpc, fireTimer, runUserFn, takeUnhandledRejection };
})
`
}
