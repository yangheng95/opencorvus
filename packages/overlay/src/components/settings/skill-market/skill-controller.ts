import { createEffect, createSignal, createMemo, on, onCleanup } from "solid-js"
import { createSkillInstallForm } from "./skill-install-form"
import { invalidateReferenceCatalog } from "../../../services/reference-catalog-refresh"
import { localeTag, t } from "../../../utils/i18n"
import { builtinSkillSearchTerms } from "../../../utils/builtin-skill-description"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import {
  pathRevealFailureText,
  pathRevealLabelKey,
  pathRevealNoticeKey,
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
  skillRemovalGroups,
  deleteSkill,
  updateSkill,
  importSkillArchive,
  importSkillFile,
  importSkillPackage,
  type SkillUpdateSource,
} from "../../../services/extensions"
import { defaultSkillMountRef, hasEffectiveSkillGrant } from "../../../services/skill-matrix-order"
import { matchesSearchTerms } from "../../../services/text-search"
import { createSearchResultNavigation } from "../../ui/SearchField"
import { type ResourceScope } from "./scope"
import { type SkillItem, type SkillLibraryRead } from "./model"
import { fileToBase64, projectSkillPayload } from "./file-import"
import { isRemoteUrl } from "./presentation"

// Each successful inventory publication replaces its scope object. Keep the
// retired receipt read-only even if the panel is reopened before a successful read.
const [retiredInventory, setRetiredInventory] = createSignal<SkillInventoryScope>()

export function retireSkillInventory(owner: SkillInventoryScope) {
  const receipt = appStore.skillInventoryScope
  if (receipt?.directory === owner.directory && receipt.authority.revision === owner.authority.revision) {
    setRetiredInventory(receipt)
  }
}

export function skillInventoryWritable() {
  const receipt = appStore.skillInventoryScope
  return !!receipt && isApiAuthorityCurrent(receipt.authority) && receipt !== retiredInventory()
}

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
  } = scope
  const nativeCommands = getHostTransport().capabilities.nativeCommands
  const canOpenRemoteUrl = createMemo(() => nativeCommands["open-url"])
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
  const canMutateSkills = () => skillInventoryCurrent() && skillInventoryWritable() && !loading()
  const poolSkills = createMemo(() => (skillInventoryCurrent() ? (appStore.skills as SkillItem[]) : []))
  const removalByName = createMemo(() =>
    new Map(skillRemovalGroups(poolSkills()).flatMap((group) => group.names.map((name) => [name, group] as const))),
  )
  const [installedSkillQuery, setInstalledSkillQuery] = createSignal("")
  const [mountingSkills, setMountingSkills] = createSignal<Set<string>>(new Set())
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

  function skillMountTarget(name: string) {
    const matrix = currentMatrix()
    if (!matrix?.active_profile) return
    const defaultSkillRef = defaultSkillMountRef(matrix.skills, name)
    if (!defaultSkillRef) return
    const expertSquadID = matrix.active_profile
    const key = JSON.stringify([expertSquadID, defaultSkillRef])
    return {
      expertSquadID, defaultSkillRef, key,
      mounted: hasEffectiveSkillGrant(matrix.matrix, defaultSkillRef),
      mounting: mountingSkills().has(key),
    }
  }

  async function handleMountSkillToActiveSquad(item: SkillItem) {
    const owner = skillScope()
    if (!owner || !canMutateSkills()) return
    const { directory } = owner
    const target = skillMountTarget(item.name)
    if (!directory || !target || target.mounted || target.mounting || item.policy === "deny") return
    const { expertSquadID, defaultSkillRef, key } = target
    const ownsTarget = () => skillScope() === owner && skillMountTarget(item.name)?.key === key
    setMountingSkills((prev) => new Set(prev).add(key))
    setNotice(undefined)
    try {
      const matrix = await batchMountSkillToSquad(
        { defaultSkillRef, expertSquadID, override: true },
        { ...owner, isCurrentDirectory: ownsTarget },
      )
      if (ownsTarget() && matrix.active_profile === expertSquadID) {
        if (!hasEffectiveSkillGrant(matrix.matrix, defaultSkillRef)) {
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
      }
    } catch (error) {
      if (ownsTarget()) setPanelError(error)
    } finally {
      if (skillScope() === owner)
        setMountingSkills((prev) => {
          const next = new Set(prev)
          next.delete(key)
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

  async function handleRemoveSkill(name: string) {
    const owner = skillScope()
    const target = removalByName().get(name)
    if (!owner || !target || !canMutateSkills() || skillConfirmOpen) return
    const ownsTarget = () => skillScope() === owner && canMutateSkills() && removalByName().get(name) === target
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
      const names = new Intl.ListFormat(localeTag()).format(target.names)
      confirmed = await nativeConfirm(t("skill.delete_confirm", { names }), {
        title: t("skill.remove_source"),
        okLabel: t("skill.remove_source"),
        okTone: "danger",
        openingGuard: ownsTarget,
      })
    } finally {
      skillConfirmOpen = false
    }
    if (!confirmed || !ownsTarget()) return
    setLoading(true)
    setNotice(undefined)
    try {
      await deleteSkill(target.source, target.kind, owner)
      retireSkillInventory(owner)
      if (skillScope() !== owner) return
      await refreshSkillLibrary(directory)
      if (skillScope() === owner) {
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
    if (!owner || !canMutateSkills()) return
    const { directory } = owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    setLoading(true)
    setNotice(undefined)
    try {
      const result = await updateSkill(item.name, source, owner)
      retireSkillInventory(owner)
      if (skillScope() !== owner) return
      await refreshSkillLibrary(directory)
      if (skillScope() === owner) {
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

  const { form, reportSkillImportFailure } = createSkillInstallForm(scope, skillScope, async (directory) => {
    const owner = skillScope()
    if (!owner || owner.directory !== directory) return
    retireSkillInventory(owner)
    await refreshSkillLibrary(directory)
  }, () => {
    setMountingSkills(new Set<string>())
    setSkillDragActive(false)
  })

  async function importProjectSkill(source: DragEvent | File[], owner = skillScope()) {
    if (!owner || owner !== skillScope() || loading() || skillConfirmOpen) return
    const { directory } = owner
    const policy = form.skillForm.policy
    const owns = () => skillScope() === owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning", origin: "skill-drop" })
      return
    }
    let startedLoading = false
    try {
      const payload = await projectSkillPayload(source, owns)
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
      if (imported) retireSkillInventory(owner)
      if (!imported || !owns()) return
      const installedNames = imported.names?.length ? imported.names.join(", ") : imported.name
      setPanelNotice("skill.drop_success", {
        vars: () => ({ name: installedNames }),
        tone: "success",
        origin: "skill-drop",
        directory,
      })
      await refreshSkillLibrary(directory)
    } catch (e) {
      if (owns()) reportSkillImportFailure(e, directory, "skill-drop")
    } finally {
      if (owns()) {
        setSkillDragActive(false)
        if (startedLoading) setLoading(false)
      }
    }
  }

  async function handleReloadSkills() {
    if (skillReadPending() || !selectedDirectory()) return
    invalidateReferenceCatalog()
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

  return {
    ...scope,
    canOpenRemoteUrl,
    ...form,
    skillDragActive,
    setSkillDragActive,
    currentSkillRead,
    skillReadPending,
    skillReloadLabel,
    skillInventoryCurrent,
    canMutateSkills,
    poolSkills,
    installedSkillQuery,
    setInstalledSkillQuery,
    matchingInstalledSkills,
    installedSkillSearchHintID,
    hasInstalledSkillResults,
    hasInstalledSkillQuery,
    installedSkillNavigation,
    skillMountTarget,
    handleMountSkillToActiveSquad,
    removalByName,
    handleRemoveSkill,
    handleUpdateSkill,
    packageUpdateServerConfigured,
    skillOpenLabel,
    handleOpenSkill,
    skillScope,
    importProjectSkill,
    handleReloadSkills,
  }
}

export type SkillModel = ReturnType<typeof createSkillController>
