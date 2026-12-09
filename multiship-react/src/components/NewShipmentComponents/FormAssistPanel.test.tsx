import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import FormAssistPanel from './FormAssistPanel'
import { aiService } from '../../api/aiService'
import type { NewShipmentModel } from './useNewShipmentModel'

vi.mock('../../api/aiService', () => ({ aiService: { formAssist: vi.fn() } }))
const formAssist = vi.mocked(aiService.formAssist)

const addr = { name: '', addressLine1: '', city: '', postalCode: '', countryCode: 'US' }
function model() {
  return {
    getAssistSnapshot: vi.fn(() => ({ values: {}, errors: {}, options: { clients: [], accounts: [], services: [], packages: [] } })),
    applyAssistPatch: vi.fn(() => ['weight']),
    submit: vi.fn(async () => {}),
    submitting: false,
    sender: addr, recipient: addr, services: [], serviceId: '', clientCode: '', carrier: 'FEDEX', accountNumber: '1',
    weight: '2', weightUnit: 'LB', length: '', width: '', height: '', dimUnit: 'IN', signatureOption: 'NONE',
    declaredValue: '', insuredValue: '', currency: 'USD', isInternational: false, items: [], reference: '',
  } as unknown as NewShipmentModel & { submit: ReturnType<typeof vi.fn>; applyAssistPatch: ReturnType<typeof vi.fn> }
}

describe('FormAssistPanel', () => {
  beforeEach(() => formAssist.mockReset())

  it('applies the patch and never submits without confirmation', async () => {
    formAssist.mockResolvedValueOnce({ reply: 'How heavy is it?', step: 'SHIPMENT', patch: {}, choices: [], readyForReview: false })
    formAssist.mockResolvedValueOnce({ reply: 'All set, please review.', step: 'REVIEW', patch: { weight: 2 }, choices: [], readyForReview: true })
    const m = model()
    render(<FormAssistPanel m={m} onClose={() => {}} generateBlockedReason={null} />)
    await screen.findByText('How heavy is it?')

    fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: '2 lb' } })
    fireEvent.click(screen.getByLabelText('Send'))

    await screen.findByTestId('form-assist-review')
    expect(m.applyAssistPatch).toHaveBeenCalledWith({ weight: 2 })
    expect(formAssist.mock.calls[1][0].history).toEqual([{ role: 'assistant', text: 'How heavy is it?' }])
    expect(m.submit).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('form-assist-confirm'))
    await waitFor(() => expect(m.submit).toHaveBeenCalledTimes(1))
  })

  it('a history suggestion fills its fields in one tap, then tells the assistant', async () => {
    const patch = { carrier: 'FEDEX', accountNumber: '123456', serviceId: 7 }
    formAssist.mockResolvedValueOnce({
      reply: 'Use your usual?', step: 'ACCOUNT', patch: {}, readyForReview: false,
      choices: [{ label: 'Usual: FEDEX · Priority (used 42×)', field: 'suggestion', value: 'cs0', patch }],
    })
    formAssist.mockResolvedValueOnce({ reply: 'Done.', step: 'SERVICE', patch: {}, choices: [], readyForReview: false })
    const m = model()
    render(<FormAssistPanel m={m} onClose={() => {}} generateBlockedReason={null} />)
    fireEvent.click(await screen.findByText('Usual: FEDEX · Priority (used 42×)'))

    expect(m.applyAssistPatch).toHaveBeenCalledWith(patch)
    await screen.findByText('Done.')
    expect(formAssist.mock.calls[1][0].message).toBe('Use this: Usual: FEDEX · Priority (used 42×)')
    expect(m.submit).not.toHaveBeenCalled()
  })

  it('keeps confirm disabled while the page would block Generate', async () => {
    formAssist.mockResolvedValueOnce({ reply: 'Review.', step: 'REVIEW', patch: {}, choices: [], readyForReview: true })
    const m = model()
    render(<FormAssistPanel m={m} onClose={() => {}} generateBlockedReason="Validate first." />)
    expect(await screen.findByTestId('form-assist-confirm')).toBeDisabled()
    expect(screen.getByText('Validate first.')).toBeInTheDocument()
  })

  it('shows an error and leaves the form alone when the AI fails', async () => {
    formAssist.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 429 }))
    const m = model()
    render(<FormAssistPanel m={m} onClose={() => {}} generateBlockedReason={null} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/Too many AI requests/)
    expect(m.applyAssistPatch).not.toHaveBeenCalled()
  })
})
