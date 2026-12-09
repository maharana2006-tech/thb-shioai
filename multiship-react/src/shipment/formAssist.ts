/**
 * Guided form-fill ("Fill with AI") — the contract between the New Shipment
 * form and the /ai/form-assist endpoint.
 *
 * The AI never touches React state directly: it returns a {@link FormPatch},
 * which {@link applyFormPatch} routes through the form's own setters. So every
 * change lands in the visible fields, and the operator can still edit by hand.
 * Nothing here submits the shipment: that stays behind the operator's explicit
 * confirmation.
 */
import type { ManualShipmentAddress } from '../api/orderService'
import type { ShipmentForm, ShipmentFormSetters, NewShipmentItemRow } from './useManualShipment'
import { blankItem } from './useManualShipment'

export const ASSIST_STEPS = ['SHIPMENT', 'SENDER', 'RECIPIENT', 'ACCOUNT', 'SERVICE', 'REVIEW'] as const
export type AssistStep = (typeof ASSIST_STEPS)[number]

export const ADDRESS_KEYS = [
  'name', 'company', 'phone', 'phoneCountryCode', 'email', 'addressLine1', 'addressLine2',
  'addressLine3', 'city', 'state', 'postalCode', 'countryCode', 'residential',
] as const

/** Scalar form fields the AI may set. Anything else in a patch is ignored. */
export const SCALAR_KEYS = [
  'clientCode', 'carrier', 'accountNumber', 'serviceId', 'packageChoice',
  'weight', 'weightUnit', 'length', 'width', 'height', 'dimUnit',
  'declaredValue', 'insuredValue', 'reference', 'signatureOption',
  'incoterms', 'currency', 'reasonForExport',
] as const
type ScalarKey = (typeof SCALAR_KEYS)[number]

export type AddressPatch = Partial<Pick<ManualShipmentAddress, (typeof ADDRESS_KEYS)[number]>>
export type ItemPatch = Partial<Pick<NewShipmentItemRow, 'description' | 'sku' | 'hsCode' | 'countryOfOrigin' | 'quantity' | 'unitValue' | 'weight'>>

export type FormPatch = Partial<Record<ScalarKey, string | number>> & {
  sender?: AddressPatch
  recipient?: AddressPatch
  /** Replaces the item list when present. */
  items?: ItemPatch[]
}

/** What the AI sees: current values, what is still wrong, and the choices it may pick from. */
export interface FormSnapshot {
  values: Record<string, unknown>
  /** Field path → validation message, from the form's own schema. */
  errors: Record<string, string>
  options: {
    clients: Array<{ code: string; name: string }>
    accounts: Array<{ carrier: string; accountNumber: string; name: string | null; isDefault: boolean }>
    services: Array<{ id: number; carrier: string; name: string; scope: string; serviceCode: string }>
    packages: Array<{ code: string; name: string; carrier: string | null }>
  }
}

const enumOf = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => {
  const s = String(v ?? '').toUpperCase()
  return (allowed as readonly string[]).includes(s) ? (s as T) : undefined
}

function mergeAddress(base: ManualShipmentAddress, p: AddressPatch): ManualShipmentAddress {
  const next: ManualShipmentAddress = { ...base }
  for (const k of ADDRESS_KEYS) {
    if (!(k in p)) continue
    const v = p[k]
    if (k === 'residential') next.residential = Boolean(v)
    else if (k === 'countryCode' || k === 'state') (next as unknown as Record<string, string>)[k] = String(v ?? '').trim().toUpperCase()
    else (next as unknown as Record<string, string>)[k] = String(v ?? '').trim()
  }
  return next
}

/**
 * Apply an AI patch through the form setters. Returns the field paths that
 * actually changed, so the UI can highlight them.
 */
export function applyFormPatch(form: ShipmentForm, set: ShipmentFormSetters, patch: FormPatch): string[] {
  const changed: string[] = []
  if (!patch || typeof patch !== 'object') return changed

  for (const side of ['sender', 'recipient'] as const) {
    const p = patch[side]
    if (!p || typeof p !== 'object') continue
    const next = mergeAddress(form[side], p)
    const diff = ADDRESS_KEYS.filter((k) => (next[k] ?? '') !== (form[side][k] ?? ''))
    if (diff.length === 0) continue
    ;(side === 'sender' ? set.setSender : set.setRecipient)(next)
    diff.forEach((k) => changed.push(`${side}.${k}`))
  }

  const str = (v: unknown) => String(v ?? '').trim()
  const s = patch as Record<string, unknown>
  const assign = <K extends ScalarKey>(key: K, value: ShipmentForm[K] | undefined, setter: (v: ShipmentForm[K]) => void) => {
    if (!(key in s) || value === undefined || value === form[key]) return
    setter(value)
    changed.push(key)
  }
  assign('clientCode', 'clientCode' in s ? str(s.clientCode) : undefined, set.setClientCode)
  assign('carrier', 'carrier' in s ? str(s.carrier).toUpperCase() : undefined, set.setCarrier)
  assign('accountNumber', 'accountNumber' in s ? str(s.accountNumber) : undefined, set.setAccountNumber)
  if ('serviceId' in s) {
    const n = Number(s.serviceId)
    assign('serviceId', Number.isInteger(n) && n > 0 ? n : undefined, set.setServiceId)
  }
  assign('packageChoice', 'packageChoice' in s ? str(s.packageChoice) : undefined, set.setPackageChoice)
  for (const k of ['weight', 'length', 'width', 'height', 'declaredValue', 'insuredValue'] as const) {
    if (!(k in s)) continue
    const n = Number(s[k])
    if (Number.isFinite(n) && n >= 0) assign(k, String(n), set[`set${k[0].toUpperCase()}${k.slice(1)}` as 'setWeight'])
  }
  assign('weightUnit', enumOf(s.weightUnit, ['LB', 'KG'] as const), set.setWeightUnit)
  assign('dimUnit', enumOf(s.dimUnit, ['IN', 'CM'] as const), set.setDimUnit)
  assign('signatureOption', enumOf(s.signatureOption, ['NONE', 'INDIRECT', 'DIRECT', 'ADULT'] as const), set.setSignatureOption)
  assign('reference', 'reference' in s ? str(s.reference) : undefined, set.setReference)
  assign('incoterms', 'incoterms' in s ? str(s.incoterms).toUpperCase() : undefined, set.setIncoterms)
  assign('currency', 'currency' in s ? str(s.currency).toUpperCase() : undefined, set.setCurrency)
  assign('reasonForExport', 'reasonForExport' in s ? str(s.reasonForExport).toUpperCase() : undefined, set.setReasonForExport)

  if (Array.isArray(patch.items) && patch.items.length > 0) {
    set.setItems(patch.items.slice(0, 999).map((it) => ({
      ...blankItem(),
      description: str(it.description),
      sku: str(it.sku),
      hsCode: str(it.hsCode).replace(/\D/g, ''),
      countryOfOrigin: str(it.countryOfOrigin).toUpperCase(),
      quantity: str(it.quantity) || '1',
      unitValue: str(it.unitValue),
      weight: str(it.weight),
    })))
    changed.push('items')
  }
  return changed
}

/** Flatten yup's ValidationError into path → message. */
export function collectErrors(err: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  const inner = (err as { inner?: Array<{ path?: string; message: string }> })?.inner ?? []
  for (const e of inner) if (e.path && !out[e.path]) out[e.path] = e.message
  return out
}
