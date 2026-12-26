import { createMemo, createSignal } from "solid-js"
import {
  DEFAULT_CUSTOM_PROVIDER_PROTOCOL,
  isProviderFormDirty,
  parseProviderModelLimits,
  parseProviderTransport,
  providerFormID,
  providerFormValues,
  providerModelIDs,
  ProviderModelLimitError,
  ProviderTransportError,
  validateProviderFormApi,
  type LanguageProtocol,
  type ProviderFormValues,
  type ProviderModelLimitFields,
  type ProviderTransportFields,
} from "../../../services/provider-form"

export function modelLimitMessageKey(error: ProviderModelLimitError) {
  return error.reason === "exceeds_context"
    ? `provider.form.model_limits_exceeds_context.${error.field}`
    : `provider.form.model_limits_invalid.${error.field}`
}

export function createProviderFields(invalidateDiscovery: () => void) {
  const [formId, setFormId] = createSignal("")
  const [formName, setFormName] = createSignal("")
  const [formApi, setFormApi] = createSignal("")
  const [formProtocol, setFormProtocol] = createSignal<LanguageProtocol>(DEFAULT_CUSTOM_PROVIDER_PROTOCOL)
  const [formEnvKey, setFormEnvKey] = createSignal("")
  const [formApiKey, setFormApiKey] = createSignal("")
  const [formModels, setFormModels] = createSignal("")
  const modelIDs = createMemo(() => providerModelIDs(formModels()))
  const [modelProtocols, setModelProtocols] = createSignal<ProviderFormValues["modelProtocols"]>(new Map())
  const [modelLimits, setModelLimits] = createSignal<ProviderFormValues["modelLimits"]>(new Map())
  const modelLimitError = createMemo(() => {
    try {
      parseProviderModelLimits(modelIDs(), modelLimits())
      return undefined
    } catch (error) {
      if (error instanceof ProviderModelLimitError) {
        return error
      }
      throw error
    }
  })
  const [transport, setTransport] = createSignal(providerFormValues({}).transport)
  const transportError = createMemo(() => {
    try {
      parseProviderTransport(transport())
    } catch (error) {
      if (error instanceof ProviderTransportError) return error.field
      throw error
    }
  })
  const [formDirectory, setFormDirectory] = createSignal<string | null>(null)
  const [formInitialValues, setFormInitialValues] = createSignal<ProviderFormValues | null>(null)
  const formApiValidation = createMemo(() => validateProviderFormApi(formApi(), formInitialValues()?.api))
  const apiErrorKey = createMemo<"provider.form.api_invalid" | "provider.form.error.api_required" | undefined>(() => {
    const result = formApiValidation()
    if (result.ok !== false) return undefined
    if (result.code === "PROVIDER_API_INVALID") return "provider.form.api_invalid"
    return formInitialValues()?.api.trim() ? "provider.form.error.api_required" : undefined
  })
  const apiInvalid = () => Boolean(apiErrorKey())
  const savedModels = createMemo(() => new Set(providerModelIDs(formInitialValues()?.models ?? "")))
  const savedConnection = createMemo(() => {
    const initial = formInitialValues()
    return initial && !formApiValidation().changed && !formApiKey().trim() && formEnvKey() === initial.env &&
      JSON.stringify(transport()) === JSON.stringify(initial.transport)
  })
  const canTestModel = (id: string) => Boolean(savedConnection() && savedModels().has(id))

  function currentFormValues(): ProviderFormValues {
    return {
      name: formName(), api: formApi(), protocol: formProtocol(), env: formEnvKey(), models: formModels(),
      modelProtocols: modelProtocols(), modelLimits: modelLimits(), transport: transport(),
    }
  }

  const formDirty = createMemo(() => {
    const initial = formInitialValues()
    if (!initial) return true
    const id = formId() || providerFormID({ id: formId(), name: formName(), api: formApi() })
    return isProviderFormDirty({
      id,
      initial,
      values: currentFormValues(),
      apiKey: formApiKey(),
    })
  })

  function resetFields() {
    loadFields("", providerFormValues({}))
    setFormApiKey("")
    setFormDirectory(null)
    setFormInitialValues(null)
  }

  function restoreFields(id: string, initial: ProviderFormValues | null, current: ProviderFormValues, apiKey: string) {
    setFormInitialValues(initial)
    setFormId(id)
    setFormName(current.name)
    setFormApi(current.api)
    setFormProtocol(current.protocol)
    setFormEnvKey(current.env)
    setFormModels(current.models)
    setModelProtocols(new Map(current.modelProtocols))
    setModelLimits(new Map(current.modelLimits))
    setTransport({ ...current.transport })
    setFormApiKey(apiKey)
  }

  function loadFields(id: string, values: ProviderFormValues) {
    setFormInitialValues(values)
    setFormId(id)
    setFormName(values.name)
    setFormApi(values.api)
    setFormProtocol(values.protocol)
    setFormEnvKey(values.env)
    setFormModels(values.models)
    setModelProtocols(values.modelProtocols)
    setModelLimits(values.modelLimits)
    setTransport(values.transport)
  }

  const editField = <T>(set: (value: T) => void) => (value: T) => {
    invalidateDiscovery()
    set(value)
  }
  const edit = {
    id: editField(setFormId),
    name: editField(setFormName),
    api: editField(setFormApi),
    protocol: editField<LanguageProtocol>(setFormProtocol),
    modelProtocol(id: string, protocol?: LanguageProtocol) {
      invalidateDiscovery()
      const next = new Map(modelProtocols())
      if (protocol) next.set(id, protocol)
      else next.delete(id)
      setModelProtocols(next)
    },
    modelLimit(id: string, field: keyof ProviderModelLimitFields, value: string) {
      invalidateDiscovery()
      const next = new Map(modelLimits())
      const current = next.get(id) ?? { input: "", context: "", output: "" }
      const updated = { ...current, [field]: value }
      if (updated.input || updated.context || updated.output) next.set(id, updated)
      else next.delete(id)
      setModelLimits(next)
    },
    transport<K extends keyof ProviderTransportFields>(field: K, value: ProviderTransportFields[K]) {
      invalidateDiscovery()
      setTransport((previous) => ({ ...previous, [field]: value }))
    },
    envKey: editField(setFormEnvKey),
    apiKey: editField(setFormApiKey),
    models: editField(setFormModels),
  }

  return {
    formDirectory, setFormDirectory, formInitialValues, currentFormValues, resetFields, loadFields, restoreFields, setFormModels,
    setModelLimits,
    fields: {
      formId, formName, formApi, formProtocol, formEnvKey, formApiKey, formModels, modelIDs, modelProtocols,
      modelLimits, modelLimitError, transport, transportError, edit, formApiValidation, apiErrorKey, apiInvalid,
      formDirty, canTestModel,
    },
  }
}
