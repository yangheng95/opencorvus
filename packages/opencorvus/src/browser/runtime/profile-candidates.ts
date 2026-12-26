import os from "node:os"
import path from "node:path"

export type NativeRemoteDebuggingBrowserId = "chrome" | "edge" | "brave" | "chromium"
function linuxChromeConfigHome(env: NodeJS.ProcessEnv, homeDir: string) {
  return env.CHROME_CONFIG_HOME?.trim() || env.XDG_CONFIG_HOME?.trim() || path.posix.join(homeDir, ".config")
}
export function linuxChromeUserDataDir(env: NodeJS.ProcessEnv, homeDir: string) {
  return path.posix.join(linuxChromeConfigHome(env, homeDir), "google-chrome")
}

export function normalizedUserDataDir(userDataDir: string, platform: NodeJS.Platform): string {
  const platformPath = platform === "win32" ? path.win32 : path.posix
  return platformPath.normalize(userDataDir.trim()).replace(/[\\/]+$/, "")
}

export function resolveDefaultBrowserUserDataDirs(input?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
}): Array<{ id: NativeRemoteDebuggingBrowserId; name: string; inspectUrl: string; userDataDir: string }> {
  const platform = input?.platform ?? process.platform
  const env = input?.env ?? process.env
  const homeDir = input?.homeDir ?? os.homedir()
  const platformPath = platform === "win32" ? path.win32 : path.posix
  const override = env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR?.trim()
  if (override) {
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: normalizedUserDataDir(override, platform),
      },
    ]
  }
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || platformPath.join(homeDir, "AppData", "Local")
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Google", "Chrome", "User Data"),
      },
      {
        id: "chrome",
        name: "Google Chrome Beta",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Google", "Chrome Beta", "User Data"),
      },
      {
        id: "chrome",
        name: "Google Chrome Dev",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Google", "Chrome Dev", "User Data"),
      },
      {
        id: "chrome",
        name: "Google Chrome Canary",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Google", "Chrome SxS", "User Data"),
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Microsoft", "Edge", "User Data"),
      },
      {
        id: "edge",
        name: "Microsoft Edge Beta",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Microsoft", "Edge Beta", "User Data"),
      },
      {
        id: "edge",
        name: "Microsoft Edge Dev",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Microsoft", "Edge Dev", "User Data"),
      },
      {
        id: "edge",
        name: "Microsoft Edge Canary",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Microsoft", "Edge SxS", "User Data"),
      },
      {
        id: "brave",
        name: "Brave",
        inspectUrl: "brave://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "BraveSoftware", "Brave-Browser", "User Data"),
      },
      {
        id: "chromium",
        name: "Chromium",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(localAppData, "Chromium", "User Data"),
      },
    ]
  }
  if (platform === "darwin") {
    const appSupport = platformPath.join(homeDir, "Library", "Application Support")
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Google", "Chrome"),
      },
      {
        id: "chrome",
        name: "Google Chrome Beta",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Google", "Chrome Beta"),
      },
      {
        id: "chrome",
        name: "Google Chrome Dev",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Google", "Chrome Dev"),
      },
      {
        id: "chrome",
        name: "Google Chrome Canary",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Google", "Chrome Canary"),
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Microsoft Edge"),
      },
      {
        id: "edge",
        name: "Microsoft Edge Beta",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Microsoft Edge Beta"),
      },
      {
        id: "edge",
        name: "Microsoft Edge Dev",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Microsoft Edge Dev"),
      },
      {
        id: "edge",
        name: "Microsoft Edge Canary",
        inspectUrl: "edge://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Microsoft Edge Canary"),
      },
      {
        id: "brave",
        name: "Brave",
        inspectUrl: "brave://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "BraveSoftware", "Brave-Browser"),
      },
      {
        id: "chromium",
        name: "Chromium",
        inspectUrl: "chrome://inspect/#remote-debugging",
        userDataDir: platformPath.join(appSupport, "Chromium"),
      },
    ]
  }
  const configHome = linuxChromeConfigHome(env, homeDir)
  return [
    {
      id: "chrome",
      name: "Google Chrome",
      inspectUrl: "chrome://inspect/#remote-debugging",
      userDataDir: env.CHROME_USER_DATA_DIR?.trim() || linuxChromeUserDataDir(env, homeDir),
    },
    {
      id: "chrome",
      name: "Google Chrome Beta",
      inspectUrl: "chrome://inspect/#remote-debugging",
      userDataDir: platformPath.join(configHome, "google-chrome-beta"),
    },
    {
      id: "chrome",
      name: "Google Chrome Dev",
      inspectUrl: "chrome://inspect/#remote-debugging",
      userDataDir: platformPath.join(configHome, "google-chrome-unstable"),
    },
    {
      id: "edge",
      name: "Microsoft Edge",
      inspectUrl: "edge://inspect/#remote-debugging",
      userDataDir: platformPath.join(configHome, "microsoft-edge"),
    },
    {
      id: "edge",
      name: "Microsoft Edge Beta",
      inspectUrl: "edge://inspect/#remote-debugging",
      userDataDir: platformPath.join(configHome, "microsoft-edge-beta"),
    },
    {
      id: "edge",
      name: "Microsoft Edge Dev",
      inspectUrl: "edge://inspect/#remote-debugging",
      userDataDir: platformPath.join(configHome, "microsoft-edge-dev"),
    },
    {
      id: "brave",
      name: "Brave",
      inspectUrl: "brave://inspect/#remote-debugging",
      userDataDir: platformPath.join(configHome, "BraveSoftware", "Brave-Browser"),
    },
    {
      id: "chromium",
      name: "Chromium",
      inspectUrl: "chrome://inspect/#remote-debugging",
      userDataDir: platformPath.join(configHome, "chromium"),
    },
  ]
}
