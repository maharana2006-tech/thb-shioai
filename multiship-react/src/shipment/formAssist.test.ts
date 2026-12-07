import { describe, expect, it, vi } from 'vitest'
import { applyFormPatch } from './formAssist'
import { initialShipmentForm, type ShipmentFormSetters } from './useManualShipment'

function setup() {
  const form = initialShipmentForm({ isReturnPath: false })
  const calls: Record<string, unknown> = {}
  const set = new Proxy({}, {
    get: (_t, key: string) => vi.fn((v: unknown) => { calls[key] = v }),
  }) as unknown as ShipmentFormSetters
  return { form, set, calls }
}

describe('applyFormPatch', () => {
  it('merges address fields and normalises country/state', () => {
    const { form, set, calls } = setup()
    const changed = applyFormPatch(form, set, { recipient: { name: ' Jo ', countryCode: 'gb', state: 'ny' } })
    expect(calls.setRecipient).toMatchObject({ name: 'Jo', countryCode: 'GB', state: 'NY', addressLine1: '' })
    expect(changed).toEqual(expect.arrayContaining(['recipient.name', 'recipient.countryCode', 'recipient.state']))
  })

  it('rejects bad enums and numbers, ignores unknown keys', () => {
    const { form, set, calls } = setup()
    const changed = applyFormPatch(form, set, {
      weight: -3, weightUnit: 'STONE', signatureOption: 'adult', serviceId: 'abc',
      ...({ orderNo: 1 } as object),
    })
    expect(calls.setWeight).toBeUndefined()
    expect(calls.setWeightUnit).toBeUndefined()
    expect(calls.setServiceId).toBeUndefined()
    expect(calls.setSignatureOption).toBe('ADULT')
    expect(changed).toEqual(['signatureOption'])
  })

  it('skips values that are already set', () => {
    const { form, set } = setup()
    expect(applyFormPatch(form, set, { currency: form.currency })).toEqual([])
  })

  it('replaces items with clean rows', () => {
    const { form, set, calls } = setup()
    applyFormPatch(form, set, { items: [{ description: 'Mug', hsCode: '6912.00', countryOfOrigin: 'cn' }] })
    expect(calls.setItems).toEqual([expect.objectContaining({ description: 'Mug', hsCode: '691200', countryOfOrigin: 'CN', quantity: '1', boxSeq: '1' })])
  })
})
