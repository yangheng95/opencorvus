import { afterEach, expect, test } from "bun:test"
import {
  composerDraftModel,
  setComposerDraft,
  setComposerDraftModel,
  setComposerDraftStore,
  workspaceComposerDraftKey,
} from "../src/services/composer-draft"
import { restoreDraftComposerModel } from "../src/services/composer-model"
import { appStore, setAppStore } from "../src/store/app"
import { setSettingsStore } from "../src/store/settings"

afterEach(() => {
  setComposerDraftStore("drafts", {})
  setSettingsStore({ directory: "", lastSelectedModel: "", lastSelectedVariant: "" })
  setAppStore({ composerModel: "", composerVariant: "" })
})

test("BL-06: populated project drafts retain their explicit model selection across project switches", () => {
  const betaDir = "C:\\workspaces\\ui-beta"
  const alphaDir = "C:\\workspaces\\ui-alpha"
  const freshDir = "C:\\workspaces\\ui-fresh"
  const betaKey = workspaceComposerDraftKey("", "", betaDir)
  const alphaKey = workspaceComposerDraftKey("", "", alphaDir)

  setSettingsStore({
    directory: betaDir,
    lastSelectedModel: "provider/astra-main",
    lastSelectedVariant: "high",
  })
  setComposerDraft(betaKey, "BETA DRAFT ONLY")
  setComposerDraftModel(betaKey, { model: "provider/astra-alt", variant: "medium" })
  expect(composerDraftModel(betaKey)).toEqual({ model: "provider/astra-alt", variant: "medium" })

  setSettingsStore({
    directory: alphaDir,
    lastSelectedModel: "provider/astra-main",
    lastSelectedVariant: "low",
  })
  setComposerDraft(alphaKey, "ALPHA DRAFT ONLY")
  setComposerDraftModel(alphaKey, { model: "provider/astra-main", variant: "low" })

  restoreDraftComposerModel(betaDir)
  expect(appStore.composerModel).toBe("provider/astra-alt")
  expect(appStore.composerVariant).toBe("medium")

  restoreDraftComposerModel(freshDir)
  expect(appStore.composerModel).toBe("provider/astra-main")
  expect(appStore.composerVariant).toBe("low")
})
