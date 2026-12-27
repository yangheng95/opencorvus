import { createEffect, createSignal, createMemo, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { t } from "../../../utils/i18n"
import { builtinSkillSearchTerms } from "../../../utils/builtin-skill-description"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import {
  pathRevealFailureText,
  pathRevealLabelKey,
  pathRevealNoticeKey,
  pickDirectory,
  revealPath,
} from "../../../services/workspace"
import { appStore, type SkillInventoryScope } from "../../../store/app"
import { getHostTransport } from "../../../services/host-transport-runtime"
import { nativeConfirm, nativeOpen } from "../../../utils/native"
import {
  batchMountSkillToSquad,
  loadInstalledSkills,
  loadSkillIssues,
  loadSkillMountMatrix,
  deleteSkill,
  installSkill,
  updateSkill,
  importSkillArchive,
  importSkillFile,
  importSkillPackage,
  type SkillUpdateSource,
} from "../../../services/extensions"
import { hasEffectiveSkillGrant } from "../../../services/skill-matrix-order"
import { matchesSearchTerms } from "../../../services/text-search"
import { createSearchResultNavigation } from "../../ui/SearchField"
import { createSettingsProjectFolderPicker } from "../SettingsProjectFolderButton"
import { type ResourceScope } from "./scope"
import { type SkillItem, type SkillLibraryRead, type FormSelectOption } from "./model"
import { fileToBase64, droppedSkillPayload } from "./file-import"
import { formatErrorDetails } from "../../../services/diagnostics"
import { projectDirectoryKey } from "../../../utils/project-directory"
import { isRemoteUrl, skillImportErrorKey, skillSourceErrorNotice } from "./presentation"
import { isHttpUrl } from "../../../utils/external-url"
import { createMarketInstall } from "./market-install"

const retainedSkillInstallDrafts = new Map<
  string,
  { type: "path" | "url" | "git"; value: string; policy: "allow" | "deny" }
>()

export function createSkillController(scope: ResourceScope) {
  const {
    refs,
    setNotice,
    loading,
    setLoading,
    setPanelNotice,
    setPanelError,
    selectedDirectory,
    currentDirectory,
    skillPanelActive,
    notifyResourceChange,
  } = scope
  const nativeCommands = getHostTransport().capabilities.nativeCommands
  const canOpenRemoteUrl = createMemo(() => nativeCommands["open-url"])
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
  const [skillDragActive, setSkillDragActive] = createSignal(false)
  const [skillRead, setSkillRead] = createSignal<SkillLibraryRead>()
  let skillReadRequest: SkillInventoryScope | undefined
  let disposed = false
  let skillConfirmOpen = false

  function ownsSkillScope(scope: SkillInventoryScope): boolean {
    return !disposed && skillPanelActive() && selectedDirectory() === scope.directory && isApiAuthorityCurrent(scope.authority)
  }

  const currentSkillRead = createMemo(() => {
    const read = skillRead()
    return read && ownsSkillScope(read) ? read : undefined
  })
  const skillReadPending = () =>
    !!(
      currentSkillRead()?.inventory.pending ||
      currentSkillRead()?.matrix.pending ||
      currentSkillRead()?.discovery.pending
    )
  const skillReloadLabel = () => t(skillReadPending() ? "skill.reloading" : "common.reload")
  const skillInventoryCurrent = () => {
    const scope = appStore.skillInventoryScope
    return scope !== null && ownsSkillScope(scope)
  }
  const poolSkills = createMemo(() => (skillInventoryCurrent() ? (appStore.skills as SkillItem[]) : []))
  const [installedSkillQuery, setInstalledSkillQuery] = createSignal("")
  const [mountingSkillNames, setMountingSkillNames] = createSignal<Set<string>>(new Set())
  const matchingInstalledSkills = createMemo(() => {
    const skills = poolSkills()
    const query = installedSkillQuery().trim()
    return query
      ? skills.filter((skill) =>
          matchesSearchTerms(query, [
            skill.name,
            ...builtinSkillSearchTerms(skill),
            (skill as SkillItem & { external_ecosystem?: string }).external_ecosystem,
            skill.compatibility,
          ]),
        )
      : skills
  })

  const installedSkillSearchHintID = "installed-skill-search-keyboard-hint"
  const hasInstalledSkillResults = () => matchingInstalledSkills().length > 0
  const hasInstalledSkillQuery = () => Boolean(installedSkillQuery().trim())
  const installedSkillNavigation = createSearchResultNavigation(
    () => {
      if (!hasInstalledSkillResults() || !refs.installedSkillList) return []
      return Array.from(refs.installedSkillList.querySelectorAll<HTMLElement>(".skill-installed-item > summary"))
    },
    {
      returnToSearch: () => (hasInstalledSkillQuery() ? refs.installedSkillSearchInput : undefined),
      pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
    },
  )
  async function refreshSkillLibrary(directory: string) {
    const owner = { directory, authority: captureApiAuthority() }
    if (!directory || !ownsSkillScope(owner)) return
    const previous = currentSkillRead()
    skillReadRequest = owner
    setSkillRead({
      ...owner,
      inventory: { ...previous?.inventory, pending: true },
      matrix: { pending: true },
      discovery: { ...previous?.discovery, pending: true },
    })
    const current = () => skillReadRequest === owner && ownsSkillScope(owner)
    const options = { ...owner, isCurrentDirectory: (candidate: string) => candidate === directory && current() }
    const returnFocus = (feedback?: HTMLDivElement) => {
      if (feedback?.isConnected && feedback.contains(document.activeElement) && refs.skillReloadButton?.isConnected) {
        refs.skillReloadButton.focus({ preventScroll: true })
      }
    }
    const inventory = async () => {
      try {
        await loadInstalledSkills(options)
        if (!current()) return
        returnFocus(refs.skillInventoryFeedback)
        setSkillRead((read) => read && { ...read, inventory: { pending: false } })
      } catch (error) {
        if (!current()) return
        setSkillRead((read) => read && { ...read, inventory: { pending: false, failure: { error } } })
      }
    }
    const discovery = async () => {
      try {
        const issues = await loadSkillIssues(options)
        if (!current()) return
        returnFocus(refs.skillDiscoveryFeedback)
        setSkillRead((read) => read && { ...read, discovery: { pending: false, issues } })
      } catch (error) {
        if (!current()) return
        setSkillRead(
          (read) =>
            read && {
              ...read,
              discovery: { pending: false, issues: previous?.discovery.issues, failure: { error } },
            },
        )
      }
    }
    const matrix = async () => {
      try {
        await loadSkillMountMatrix(options)
        if (current()) setSkillRead((read) => read && { ...read, matrix: { pending: false } })
      } catch (error) {
        if (current()) setSkillRead((read) => read && { ...read, matrix: { pending: false, failure: { error } } })
      }
    }
    await Promise.all([inventory(), discovery(), matrix()])
    if (skillReadRequest === owner) skillReadRequest = undefined
  }

  const currentMatrix = () => {
    const read = currentSkillRead()?.matrix
    return read && !read.pending && !read.failure ? appStore.skillMounts : undefined
  }

  function isSkillMountedInActiveSquad(skillName: string): boolean {
    return hasEffectiveSkillGrant(currentMatrix()?.matrix ?? [], skillName)
  }

  async function handleMountSkillToActiveSquad(item: SkillItem) {
    const owner = skillScope()
    if (!owner) return
    const { directory } = owner
    const expertSquadID = currentMatrix()?.active_profile
    if (!directory || !expertSquadID || mountingSkillNames().has(item.name)) return
    setMountingSkillNames((prev) => new Set(prev).add(item.name))
    setNotice(undefined)
    try {
      const matrix = await batchMountSkillToSquad(
        { skillName: item.name, expertSquadID, override: true },
        {
          ...owner,
          isCurrentDirectory: () => skillScope() === owner && appStore.skillMounts?.active_profile === expertSquadID,
        },
      )
      if (skillScope() === owner && appStore.skillMounts?.active_profile === expertSquadID) {
        if (!hasEffectiveSkillGrant(matrix.matrix, item.name)) {
          setPanelNotice("skill.mount_unavailable", {
            tone: "warning",
            vars: () => ({ name: item.name, squad: expertSquadID }),
          })
          return
        }
        setPanelNotice("skill.mount_to_squad_success", {
          tone: "success",
          vars: () => ({ name: item.name, squad: matrix.active_profile }),
        })
        notifyResourceChange()
      }
    } catch (error) {
      if (skillScope() === owner) setPanelError(error)
    } finally {
      if (skillScope() === owner)
        setMountingSkillNames((prev) => {
          const next = new Set(prev)
          next.delete(item.name)
          return next
        })
    }
  }

  onCleanup(() => {
    disposed = true
    skillReadRequest = undefined
  })
  const skillOwner = createMemo(() =>
    skillPanelActive()
      ? Object.freeze({ directory: selectedDirectory(), authority: captureApiAuthority() })
      : undefined,
  )

  const skillScope = () => (disposed ? undefined : skillOwner())

  async function handleRemoveSkill(source: string, kind: string, name: string) {
    const owner = skillScope()
    if (!owner || loading() || skillConfirmOpen) return
    const { directory } = owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    const visibleBefore = matchingInstalledSkills().map((item) => item.name)
    const deletedIndex = visibleBefore.indexOf(name)
    const activeBefore = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    skillConfirmOpen = true
    let confirmed = false
    try {
      confirmed = await nativeConfirm(t("skill.delete_confirm", { name }), {
        okTone: "danger",
        openingGuard: () => skillScope() === owner && !loading(),
      })
    } finally {
      skillConfirmOpen = false
    }
    if (!confirmed || skillScope() !== owner || loading()) return
    setLoading(true)
    setNotice(undefined)
    try {
      await deleteSkill(source, kind, owner)
      if (skillScope() !== owner) return
      await refreshSkillLibrary(directory)
      if (skillScope() === owner) {
        notifyResourceChange()
        window.requestAnimationFrame(() => {
          if (skillScope() !== owner) return
          const active = document.activeElement
          if (active && active !== document.body && active !== activeBefore && active.isConnected) return
          const summaries = Array.from(
            refs.installedSkillList?.querySelectorAll<HTMLElement>(".skill-installed-item > summary") ?? [],
          )
          if (summaries.length > 0) {
            const target = summaries[Math.min(Math.max(0, deletedIndex), summaries.length - 1)]
            if (target?.isConnected) {
              target.focus({ preventScroll: true })
              return
            }
          }
          if (refs.installedSkillSearchInput?.isConnected) {
            refs.installedSkillSearchInput.focus({ preventScroll: true })
            return
          }
          if (refs.skillInstallTrigger?.isConnected) {
            refs.skillInstallTrigger.focus({ preventScroll: true })
          }
        })
      }
    } catch (e) {
      if (skillScope() === owner) setPanelError(e)
    } finally {
      if (skillScope() === owner) setLoading(false)
    }
  }

  const packageUpdateServerConfigured = createMemo(() => {
    const config = appStore.config as { package_updates?: { server_url?: unknown } } | null
    return typeof config?.package_updates?.server_url === "string" && config.package_updates.server_url.trim().length > 0
  })

  async function handleUpdateSkill(item: SkillItem, source: SkillUpdateSource) {
    const owner = skillScope()
    if (!owner || loading()) return
    const { directory } = owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    setLoading(true)
    setNotice(undefined)
    try {
      const result = await updateSkill(item.name, source, owner)
      if (skillScope() !== owner) return
      await refreshSkillLibrary(directory)
      if (skillScope() === owner) {
        notifyResourceChange()
        setPanelNotice("skill.update_success", {
          vars: () => ({ name: result.name, version: result.version || t("skill.builtin") }),
          tone: "success",
        })
      }
    } catch (e) {
      if (skillScope() === owner) {
        const body = e instanceof ApiError && e.body && typeof e.body === "object"
          ? (e.body as { name?: unknown })
          : undefined
        if (body?.name === "PackageUpdateServerNotConfiguredError") {
          setPanelNotice("skill.update_server_not_configured", { tone: "warning" })
        } else {
          setPanelError(e)
        }
      }
    } finally {
      if (skillScope() === owner) setLoading(false)
    }
  }

  // A remote skill still opens as a link; a local one is revealed by whatever
  // this host supports, so the button has to say which of the two it will do.
  function skillOpenLabel(location: string): string {
    return isRemoteUrl(location) ? t("skill.open_button_title") : t(pathRevealLabelKey())
  }

  async function handleOpenSkill(location: string) {
    const owner = skillScope()
    if (!owner) return
    if (isRemoteUrl(location)) {
      if (!canOpenRemoteUrl()) return
      try {
        const opened = await nativeOpen(location)
        if (!opened) throw new Error("native open returned false")
      } catch (e) {
        if (skillScope() === owner) setPanelError(e, "skill.open_failed")
      }
      return
    }
    try {
      const outcome = await revealPath(location)
      if (skillScope() !== owner) return
      const notice = pathRevealNoticeKey(outcome)
      if (notice) setPanelNotice(notice, { vars: () => ({ path: location }), tone: "success" })
    } catch (e) {
      if (skillScope() === owner) setPanelError(pathRevealFailureText(e))
    }
  }

  // ── Add Skill inline form ──

  const [showAddSkill, setShowAddSkill] = createSignal(false)
  const [skillInstallRequest, setSkillInstallRequest] = createSignal<{ directory: string; authority: ApiAuthority }>()
  const skillInstallPending = () => skillInstallRequest() !== undefined

  const initialSkillForm = {
    type: "path" as "path" | "url" | "git",
    value: "",
    policy: "allow" as "allow" | "deny",
  }
  const skillDraftKey = (owner = skillOwner()) =>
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
        disposed ||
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
        if (!disposed && !showAddSkill() && refs.skillInstallTrigger?.isConnected && document.activeElement === document.body) {
          refs.skillInstallTrigger.focus({ preventScroll: true })
        }
      })
    }
  }

  createEffect(
    on(
      skillOwner,
      (owner) => {
        market.resetMarket()
        const saved = retainedSkillInstallDrafts.get(skillDraftKey(owner))
        updateSkillForm({ ...(saved ?? initialSkillForm) })
        market.setMarketQuery("")
        market.setMarketPolicy("deny")
        setNotice(undefined)
        setMountingSkillNames(new Set<string>())
        setLoading(false)
        setSkillInstallRequest(undefined)
        closeSkillInstallForm(false)
        setSkillDragActive(false)
      },
      { defer: true },
    ),
  )
  onCleanup(() => {
    setSkillInstallRequest(undefined)
  })

  function reportSkillImportFailure(error: unknown, directory: string, origin: "panel" | "skill-install" = "panel") {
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
    try {
      const installed = await installSkill(skillForm.type, value, skillForm.policy, {
        ...request,
        isCurrentDirectory: (candidate) => candidate === directory && owns(),
      })
      if (!owns()) return
      retainedSkillInstallDrafts.delete(skillDraftKey())
      updateSkillForm({ ...initialSkillForm })
      closeSkillInstallForm(true)
      const installedLabel = installed?.source?.trim() || value
      setPanelNotice("skill.market_install_success", {
        vars: () => ({ name: installedLabel }),
        tone: "success",
        directory,
      })
      await refreshSkillLibrary(directory)
      if (owns()) notifyResourceChange()
    } catch (e) {
      if (owns()) reportSkillImportFailure(e, directory, "skill-install")
    } finally {
      if (!disposed && skillInstallRequest() === request) setSkillInstallRequest(undefined)
    }
  }

  async function handleDroppedSkillDrop(event: DragEvent) {
    const owner = skillScope()
    if (!owner || loading() || skillConfirmOpen) return
    const { directory } = owner
    const policy = skillForm.policy
    const owns = () => skillScope() === owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    let startedLoading = false
    try {
      const payload = await droppedSkillPayload(event, owns)
      if (!payload || !owns() || loading() || skillConfirmOpen) return
      skillConfirmOpen = true
      let approved = false
      try {
        approved = await nativeConfirm(
          t("skill.drop_confirm", {
            name: payload.sourceName,
            policy: t(`skill.policy.${policy}`),
          }),
          { openingGuard: () => owns() && !loading() },
        )
      } finally {
        skillConfirmOpen = false
      }
      if (!approved || !owns() || loading()) return
      startedLoading = true
      setLoading(true)
      setNotice(undefined)
      const archive = payload.archive && (await fileToBase64(payload.archive))
      if (!owns()) return
      const content = payload.file && (await payload.file.text())
      if (!owns()) return
      const imported =
        payload.archive && archive !== undefined
          ? await importSkillArchive(payload.archive.name, archive, policy, owner)
          : payload.files
            ? await importSkillPackage(payload.sourceName, payload.files, policy, owner)
            : payload.file && content !== undefined
              ? await importSkillFile(payload.file.name, content, policy, owner)
              : undefined
      if (!imported || !owns()) return
      const installedNames = imported.names?.length ? imported.names.join(", ") : imported.name
      setPanelNotice("skill.drop_success", { vars: () => ({ name: installedNames }), tone: "success" })
      await refreshSkillLibrary(directory)
      if (owns()) notifyResourceChange()
    } catch (e) {
      if (owns()) reportSkillImportFailure(e, directory)
    } finally {
      if (owns()) {
        setSkillDragActive(false)
        if (startedLoading) setLoading(false)
      }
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

  async function handleReloadSkills() {
    if (skillReadPending() || !selectedDirectory()) return
    await refreshSkillLibrary(currentDirectory())
  }

  createEffect(
    on(
      () => (skillPanelActive() ? ([selectedDirectory(), captureApiAuthority().revision] as const) : undefined),
      (scope) => {
        setInstalledSkillQuery("")
        if (!scope?.[0]) return
        void refreshSkillLibrary(currentDirectory())
        onCleanup(() => {
          skillReadRequest = undefined
          setSkillRead(undefined)
        })
      },
    ),
  )

  const skillProjectPicker = createSettingsProjectFolderPicker({
    directory: selectedDirectory,
    projectScopeTrigger: () => refs.skillProjectScopeTrigger,
    active: skillPanelActive,
  })

  return {
    ...scope,
    canOpenRemoteUrl,
    canPickSkillDirectory,
    skillSourceOptions,
    ...market,
    skillPolicyOptions,
    skillDragActive,
    setSkillDragActive,
    currentSkillRead,
    skillReadPending,
    skillReloadLabel,
    skillInventoryCurrent,
    poolSkills,
    installedSkillQuery,
    setInstalledSkillQuery,
    mountingSkillNames,
    matchingInstalledSkills,
    installedSkillSearchHintID,
    hasInstalledSkillResults,
    hasInstalledSkillQuery,
    installedSkillNavigation,
    currentMatrix,
    isSkillMountedInActiveSquad,
    handleMountSkillToActiveSquad,
    handleRemoveSkill,
    handleUpdateSkill,
    packageUpdateServerConfigured,
    skillOpenLabel,
    handleOpenSkill,
    showAddSkill,
    openSkillInstallForm,
    skillInstallPending,
    skillForm,
    setSkillForm,
    skillUrlError,
    setSkillUrlError,
    clearSkillInstallNotice,
    closeSkillInstallForm,
    handleAddSkill,
    handleDroppedSkillDrop,
    handleBrowseFolder,
    handleReloadSkills,
    skillProjectPicker,
  }
}

export type SkillModel = ReturnType<typeof createSkillController>
