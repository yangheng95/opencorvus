import { createEffect, createSignal, createMemo, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { t } from "../../../utils/i18n"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { pickDirectory } from "../../../services/workspace"
import type { SkillInventoryScope } from "../../../store/app"
import { getHostTransport } from "../../../services/host-transport-runtime"
import { installSkill } from "../../../services/extensions"
import { createSettingsProjectFolderPicker } from "../SettingsProjectFolderButton"
import { type ResourceScope } from "./scope"
import type { FormSelectOption } from "./model"
import { formatErrorDetails } from "../../../services/diagnostics"
import { projectDirectoryKey } from "../../../utils/project-directory"
import { skillImportErrorKey, skillSourceErrorNotice } from "./presentation"
import { isHttpUrl } from "../../../utils/external-url"
import { setUnsavedExitGuardState } from "../../../services/unsaved-exit-guard"
import { createMarketInstall } from "./market-install"

const retainedSkillInstallDrafts = new Map<
  string,
  { type: "path" | "url" | "git"; value: string; policy: "allow" | "deny" }
>()

export function createSkillInstallForm(
  scope: ResourceScope,
  skillScope: () => SkillInventoryScope | undefined,
  refreshSkillLibrary: (directory: string) => Promise<void>,
  resetInventoryActions: () => void,
) {
  const {
    refs,
    setNotice,
    setLoading,
    setPanelNotice,
    setPanelError,
    selectedDirectory,
    currentDirectory,
    skillPanelActive,
    notifyResourceChange,
  } = scope
  const nativeCommands = getHostTransport().capabilities.nativeCommands
  const canPickSkillDirectory = createMemo(() => nativeCommands["workspace.pickDir"])
  const skillSourceOptions = (): FormSelectOption[] => [
    { value: "path", label: t("skill.source.path") },
    { value: "url", label: t("skill.source.url") },
    { value: "git", label: t("skill.source.git") },
  ]
  const skillPolicyOptions = (): FormSelectOption[] => [
    { value: "allow", label: t("skill.policy.allow") },
    { value: "deny", label: t("skill.policy.deny") },
  ]
  // ── Add Skill inline form ──

  const [showAddSkill, setShowAddSkill] = createSignal(false)
  const [skillInstallRequest, setSkillInstallRequest] = createSignal<{ directory: string; authority: ApiAuthority }>()
  const skillInstallPending = () => skillInstallRequest() !== undefined

  const initialSkillForm = {
    type: "path" as "path" | "url" | "git",
    value: "",
    policy: "allow" as "allow" | "deny",
  }
  const skillDraftKey = (owner = skillScope()) =>
    owner?.directory ? JSON.stringify([owner.authority.revision, projectDirectoryKey(owner.directory)]) : ""
  const restoredDraft = retainedSkillInstallDrafts.get(skillDraftKey())
  const [skillForm, updateSkillForm] = createStore({ ...(restoredDraft ?? initialSkillForm) })
  const [skillUrlError, setSkillUrlError] = createSignal(false)
  let pickerSequence = 0
  const market = createMarketInstall(scope, skillScope, refreshSkillLibrary)

  // Persist only operator edits. Hydrating a new project must never publish the previous form under its key.
  function setSkillForm<K extends keyof typeof initialSkillForm>(field: K, value: (typeof initialSkillForm)[K]) {
    const key = skillDraftKey()
    if (!key) return
    updateSkillForm({ ...skillForm, [field]: value })
    if (
      skillForm.type === initialSkillForm.type &&
      skillForm.value === initialSkillForm.value &&
      skillForm.policy === initialSkillForm.policy
    ) {
      retainedSkillInstallDrafts.delete(key)
    } else {
      retainedSkillInstallDrafts.set(key, {
        type: skillForm.type,
        value: skillForm.value,
        policy: skillForm.policy,
      })
    }
  }

  function clearSkillInstallNotice() {
    setNotice((current) => (current?.origin === "skill-install" ? undefined : current))
  }

  function openSkillInstallForm() {
    if (skillInstallPending()) return
    const directory = selectedDirectory()
    const authority = captureApiAuthority()
    const previousFocus = document.activeElement
    setShowAddSkill(true)
    queueMicrotask(() => {
      if (
        !skillScope() ||
        !skillPanelActive() ||
        !showAddSkill() ||
        selectedDirectory() !== directory ||
        !isApiAuthorityCurrent(authority)
      )
        return
      if (document.activeElement === previousFocus && refs.skillInstallValueInput?.isConnected) {
        refs.skillInstallValueInput.focus()
      }
    })
  }

  function closeSkillInstallForm(restoreFocus: boolean) {
    const hadFocus = restoreFocus && refs.skillInstallForm?.contains(document.activeElement)
    pickerSequence++
    clearSkillInstallNotice()
    setSkillUrlError(false)
    setShowAddSkill(false)
    if (hadFocus) {
      queueMicrotask(() => {
        if (skillScope() && !showAddSkill() && refs.skillInstallTrigger?.isConnected && document.activeElement === document.body) {
          refs.skillInstallTrigger.scrollIntoView({ block: "nearest" })
          refs.skillInstallTrigger.focus({ preventScroll: true })
        }
      })
    }
  }

  createEffect(
    on(
      skillScope,
      (owner) => {
        market.resetMarket()
        const saved = retainedSkillInstallDrafts.get(skillDraftKey(owner))
        updateSkillForm({ ...(saved ?? initialSkillForm) })
        market.setMarketQuery("")
        market.setMarketPolicy("deny")
        setNotice(undefined)
        resetInventoryActions()
        setLoading(false)
        setSkillInstallRequest(undefined)
        closeSkillInstallForm(false)
      },
      { defer: true },
    ),
  )
  createEffect(() => {
    const dirty =
      showAddSkill() &&
      (skillForm.type !== initialSkillForm.type ||
        skillForm.value.trim().length > 0 ||
        skillForm.policy !== initialSkillForm.policy)
    setUnsavedExitGuardState("settings:skill-install-form", dirty)
  })

  onCleanup(() => {
    setUnsavedExitGuardState("settings:skill-install-form", false)
    setSkillInstallRequest(undefined)
  })

  function reportSkillImportFailure(
    error: unknown,
    directory: string,
    origin: "panel" | "skill-install" | "skill-drop" = "panel",
  ) {
    const resolved = skillSourceErrorNotice(error)
    if (!resolved) return setPanelError(error, skillImportErrorKey(error), { origin, directory })
    setPanelNotice(resolved.key, {
      vars: resolved.vars, details: formatErrorDetails(error), origin, directory, tone: "error",
    })
  }

  async function handleAddSkill() {
    if (!showAddSkill() || skillInstallPending()) return
    const value = skillForm.value.trim()
    if (!value) return
    if (skillForm.type === "url" && !isHttpUrl(value)) {
      setSkillUrlError(true)
      if (refs.skillInstallValueInput?.isConnected) refs.skillInstallValueInput.focus()
      return
    }
    setSkillUrlError(false)
    const directory = currentDirectory()
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    const request = skillScope()
    if (!request || request.directory !== directory) return
    const owns = () => skillInstallRequest() === request && skillScope() === request
    setSkillInstallRequest(request)
    setNotice(undefined)
    const submittedPolicy = skillForm.policy
    try {
      const installed = await installSkill(skillForm.type, value, submittedPolicy, {
        ...request,
        isCurrentDirectory: (candidate) => candidate === directory && owns(),
      })
      if (!owns()) return
      retainedSkillInstallDrafts.delete(skillDraftKey())
      updateSkillForm({ ...initialSkillForm })
      closeSkillInstallForm(true)
      const installedLabel = installed?.source?.trim() || value
      if (submittedPolicy === "deny") {
        setPanelNotice("skill.policy.deny", {
          tone: "warning",
          details: `${installedLabel} · ${t("skill.policy")}: ${t("skill.policy.deny")}`,
          directory,
        })
      } else {
        setPanelNotice("skill.market_install_success", {
          vars: () => ({ name: installedLabel }),
          tone: "success",
          directory,
        })
      }
      await refreshSkillLibrary(directory)
      if (owns()) notifyResourceChange()
    } catch (e) {
      if (owns()) reportSkillImportFailure(e, directory, "skill-install")
    } finally {
      if (skillScope() && skillInstallRequest() === request) setSkillInstallRequest(undefined)
    }
  }

  async function handleBrowseFolder() {
    const owner = skillScope()
    if (!owner || !canPickSkillDirectory()) return
    const sequence = ++pickerSequence
    const current = () =>
      skillScope() === owner && sequence === pickerSequence && showAddSkill() && skillForm.type === "path"
    try {
      const selected = await pickDirectory()
      if (selected && current()) setSkillForm("value", selected)
    } catch (error) {
      if (current())
        setPanelError(error, "skill.pick_folder_failed", { origin: "skill-install", directory: owner.directory })
    }
  }

  const skillProjectPicker = createSettingsProjectFolderPicker({
    directory: selectedDirectory,
    projectScopeTrigger: () => refs.skillProjectScopeTrigger,
    active: skillPanelActive,
  })

  return {
    reportSkillImportFailure,
    form: {
      canPickSkillDirectory, skillSourceOptions, ...market, skillPolicyOptions, showAddSkill, openSkillInstallForm,
      skillInstallPending, skillForm, setSkillForm, skillUrlError, setSkillUrlError, clearSkillInstallNotice,
      closeSkillInstallForm, handleAddSkill, handleBrowseFolder, skillProjectPicker,
    },
  }
}
