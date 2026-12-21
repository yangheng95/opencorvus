import { createMemo, createSignal } from "solid-js"
import {
  DEFAULT_CUSTOM_PROVIDER_PROTOCOL,
  validateProviderFormApi,
  type ProviderFormValues,
} from "../../../services/provider-form"

export function createProviderFields(invalidateDiscovery: () => void) {
  const [formId, setFormId] = createSignal("")
  const [formName, setFormName] = createSignal("")
  const [formApi, setFormApi] = createSignal("")
  const [formNpm, setFormNpm] = createSignal<string>(DEFAULT_CUSTOM_PROVIDER_PROTOCOL)
  const [formEnvKey, setFormEnvKey] = createSignal("")
  const [formApiKey, setFormApiKey] = createSignal("")
  const [formModels, setFormModels] = createSignal("")
  const [formDirectory, setFormDirectory] = createSignal<string | null>(null)
  const [formInitialValues, setFormInitialValues] = createSignal<ProviderFormValues | null>(null)
  const formApiValidation = createMemo(() => validateProviderFormApi(formApi(), formInitialValues()?.api))
  const apiInvalid = () => Boolean(formApi().trim()) && !formApiValidation().ok

  function currentFormValues(): ProviderFormValues {
    return { name: formName(), api: formApi(), npm: formNpm(), env: formEnvKey(), models: formModels() }
  }

  function resetFields() {
    setFormId("")
    setFormName("")
    setFormApi("")
    setFormNpm(DEFAULT_CUSTOM_PROVIDER_PROTOCOL)
    setFormEnvKey("")
    setFormApiKey("")
    setFormModels("")
    setFormDirectory(null)
    setFormInitialValues(null)
  }

  function loadFields(id: string, values: ProviderFormValues) {
    setFormInitialValues(values)
    setFormId(id)
    setFormName(values.name)
    setFormApi(values.api)
    setFormNpm(values.npm ?? "")
    setFormEnvKey(values.env)
    setFormModels(values.models)
  }

  const editField = (set: (value: string) => void) => (value: string) => {
    invalidateDiscovery()
    set(value)
  }
  const edit = {
    id: editField(setFormId),
    name: editField(setFormName),
    api: editField(setFormApi),
    npm: editField(setFormNpm),
    envKey: editField(setFormEnvKey),
    apiKey: editField(setFormApiKey),
    models: editField(setFormModels),
  }

  return {
    formDirectory, setFormDirectory, formInitialValues, currentFormValues, resetFields, loadFields, setFormModels,
    fields: { formId, formName, formApi, formNpm, formEnvKey, formApiKey, formModels, edit, formApiValidation, apiInvalid },
  }
}
