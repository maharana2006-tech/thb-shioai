import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { FiArrowUp, FiCheck, FiEdit2, FiX, FiZap } from 'react-icons/fi'
import { aiService, type FormAssistTurn } from '../../api/aiService'
import { ASSIST_STEPS, type AssistStep, type FormPatch } from '../../shipment/formAssist'
import type { NewShipmentModel } from './useNewShipmentModel'
import { BTN_GHOST_SM, BTN_PRIMARY_SM } from '../ui/buttons'

/**
 * Guided "Fill with AI" for the New Shipment form. The assistant asks for
 * the shipment step by step and writes the answers into the form's own
 * fields. It never generates a label: the Confirm button on the review card
 * runs the page's normal submit, with all its usual checks.
 */

const STEP_LABEL: Record<AssistStep, string> = {
  SHIPMENT: 'Shipment', SENDER: 'Sender', RECIPIENT: 'Recipient',
  ACCOUNT: 'Account', SERVICE: 'Service', REVIEW: 'Review',
}

/** Which page section a filled field lives in, for the highlight flash. */
const sectionFor = (path: string): string => {
  if (path.startsWith('sender') || path.startsWith('recipient')) return 'sec-addresses'
  if (['carrier', 'accountNumber', 'serviceId', 'signatureOption'].includes(path)) return 'sec-service'
  if (['weight', 'weightUnit', 'length', 'width', 'height', 'dimUnit', 'packageChoice', 'declaredValue', 'insuredValue'].includes(path)) return 'sec-packages'
  if (path === 'items') return 'sec-items'
  if (['incoterms'].includes(path)) return 'sec-customs'
  return 'sec-shipment'
}

const flash = (paths: string[]) => {
  for (const id of new Set(paths.map(sectionFor))) {
    const el = document.getElementById(id)
    if (!el) continue
    el.classList.add('ring-2', 'ring-[#d9a441]', 'transition-shadow')
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-[#d9a441]'), 1600)
  }
}

const FIELD_LABEL: Record<string, string> = {
  clientCode: 'client', carrier: 'carrier', accountNumber: 'account', serviceId: 'service',
  packageChoice: 'package', weight: 'weight', weightUnit: 'weight unit', length: 'length', width: 'width',
  height: 'height', dimUnit: 'dimension unit', declaredValue: 'declared value', insuredValue: 'insured value',
  reference: 'reference', signatureOption: 'signature', incoterms: 'incoterms', currency: 'currency',
  reasonForExport: 'reason for export', items: 'items',
}
const labelOf = (p: string) => {
  const [side, key] = p.split('.')
  return key ? `${side} ${key.replace(/([A-Z])/g, ' $1').toLowerCase()}` : (FIELD_LABEL[p] ?? p)
}

type Msg =
  | { kind: 'user'; text: string }
  | { kind: 'ai'; text: string; filled: string[]; choices: FormAssistTurn['choices'] }
  | { kind: 'error'; text: string }

interface Props {
  m: NewShipmentModel
  onClose: () => void
  /** Why Generate is blocked right now (same gate as the page's own button), or null. */
  generateBlockedReason: string | null
}

export default function FormAssistPanel({ m, onClose, generateBlockedReason }: Props) {
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState<AssistStep>('SHIPMENT')
  const [ready, setReady] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const started = useRef(false)

  useEffect(() => {
    listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [msgs, busy, ready])

  const historyOf = (list: Msg[]) => list
    .filter((x): x is Exclude<Msg, { kind: 'error' }> => x.kind !== 'error')
    .map((x) => ({ role: x.kind === 'user' ? 'user' as const : 'assistant' as const, text: x.text }))
    .filter((t) => t.text.trim())
    .slice(-40)

  const send = async (text: string) => {
    if (busy) return
    const shown = text.trim()
    const prior = msgs
    if (shown) setMsgs((cur) => [...cur, { kind: 'user', text: shown }])
    setInput('')
    setBusy(true)
    setReady(false)
    try {
      const r = await aiService.formAssist({
        message: shown || undefined,
        history: historyOf(prior),
        snapshot: m.getAssistSnapshot(),
      })
      const filled = m.applyAssistPatch(r.patch as FormPatch)
      if (filled.length) flash(filled)
      setStep(r.step)
      setReady(r.readyForReview)
      setMsgs((cur) => [...cur, { kind: 'ai', text: r.reply, filled, choices: r.choices ?? [] }])
    } catch (e) {
      const status = (e as { status?: number })?.status
      setMsgs((cur) => [...cur, {
        kind: 'error',
        text: status === 429
          ? 'Too many AI requests right now. Wait a few seconds and send again.'
          : status === 503
            ? 'AI assist is not configured for this workspace.'
            : 'The assistant could not answer. Your form is unchanged. Try again.',
      }])
    } finally {
      setBusy(false)
    }
  }

  // Opening turn: the assistant looks at the form and starts where input is needed.
  useEffect(() => {
    if (started.current) return
    started.current = true
    void send('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The pick goes back as a message so the server-checked patch sets it, and
  // the snapshot the model sees next is the one the form actually has.
  const pick = (c: FormAssistTurn['choices'][number]) => {
    void send(`I picked ${c.label} (${c.field} = ${c.value}).`)
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (input.trim()) void send(input)
    }
  }

  const stepIdx = ASSIST_STEPS.indexOf(step)
  const lastAi = [...msgs].reverse().find((x) => x.kind === 'ai')

  return (
    <aside
      data-testid="form-assist-panel"
      className="fixed bottom-4 right-4 top-20 z-40 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-[#e3d9c4] bg-[#fffdf8] shadow-xl"
    >
      <header className="flex items-center gap-2 border-b border-[#efe7d6] px-4 py-3">
        <FiZap className="h-4 w-4 text-[#b07d1f]" />
        <div className="flex-1 text-[13px] font-semibold text-[#1f150c]">Fill with AI</div>
        <button type="button" onClick={onClose} aria-label="Close assistant" className="rounded-md p-1 text-[#5a4526] hover:bg-[#f4eede]">
          <FiX className="h-4 w-4" />
        </button>
      </header>

      <ol className="flex gap-1 border-b border-[#efe7d6] px-3 py-2" aria-label="Steps">
        {ASSIST_STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            className={`flex-1 rounded-md px-1 py-1 text-center text-[10px] font-semibold ${
              i < stepIdx ? 'bg-[#e8f1e4] text-[#2f5d24]' : s === step ? 'bg-[#1f150c] text-[#f4eede]' : 'bg-[#f4eede] text-[#8a7650]'
            }`}
          >
            {i < stepIdx ? <FiCheck className="mx-auto h-3 w-3" /> : STEP_LABEL[s]}
          </li>
        ))}
      </ol>

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-[12.5px] leading-relaxed">
        {msgs.map((x, i) => x.kind === 'user' ? (
          <div key={i} className="ml-8 rounded-xl bg-[#1f150c] px-3 py-2 text-[#f4eede]">{x.text}</div>
        ) : x.kind === 'error' ? (
          <div key={i} role="alert" className="rounded-xl border border-[#f0c9c0] bg-[#fdf1ee] px-3 py-2 text-[#8a2c17]">{x.text}</div>
        ) : (
          <div key={i} className="mr-6 space-y-2">
            <div className="whitespace-pre-wrap rounded-xl border border-[#efe7d6] bg-white px-3 py-2 text-[#1f150c]">{x.text}</div>
            {x.filled.length > 0 && (
              <div className="flex flex-wrap gap-1 text-[10.5px] text-[#5a4526]">
                <FiEdit2 className="mt-0.5 h-3 w-3" />
                Filled: {x.filled.map(labelOf).join(', ')}
              </div>
            )}
            {x === lastAi && x.choices.length > 0 && !busy && (
              <div className="flex flex-wrap gap-1.5">
                {x.choices.map((c) => (
                  <button key={`${c.field}:${c.value}`} type="button" className={BTN_GHOST_SM} onClick={() => pick(c)}>
                    {c.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="text-[11.5px] italic text-[#8a7650]">Thinking…</div>}

        {ready && !busy && <ReviewCard m={m} blockedReason={generateBlockedReason} onEdit={() => setReady(false)} />}
      </div>

      <footer className="border-t border-[#efe7d6] p-3">
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
            rows={2}
            disabled={busy}
            placeholder="Answer, or say what to change…"
            aria-label="Message the assistant"
            className="flex-1 resize-none rounded-xl border border-[#e3d9c4] bg-white px-3 py-2 text-[12.5px] focus:border-[#cdbf9f] focus:outline-none"
          />
          <button type="button" className={BTN_PRIMARY_SM} disabled={busy || !input.trim()} onClick={() => void send(input)} aria-label="Send">
            <FiArrowUp className="h-3.5 w-3.5" />
          </button>
        </div>
      </footer>
    </aside>
  )
}

/** Everything the label will be bought with, for the operator to check before confirming. */
function ReviewCard({ m, blockedReason, onEdit }: { m: NewShipmentModel; blockedReason: string | null; onEdit: () => void }) {
  const addr = (a: typeof m.sender) => [a.name, a.company, a.addressLine1, a.addressLine2,
    [a.city, a.state, a.postalCode].filter(Boolean).join(' '), a.countryCode, a.phone, a.email].filter(Boolean).join('\n')
  const service = m.services.find((s) => s.id === m.serviceId)
  const rows: Array<[string, string]> = [
    ['Client', m.clientCode || '—'],
    ['From', addr(m.sender)],
    ['To', addr(m.recipient) + (m.recipient.residential ? '\n(residential)' : '')],
    ['Carrier · account', [m.carrier, m.accountNumber].filter(Boolean).join(' · ') || '—'],
    ['Service', service?.name ?? '—'],
    ['Package', `${m.weight || '?'} ${m.weightUnit}${m.length ? ` · ${m.length}×${m.width}×${m.height} ${m.dimUnit}` : ''}`],
    ['Signature', m.signatureOption],
    ['Declared · insured', `${m.declaredValue || '—'} · ${m.insuredValue || '—'} ${m.currency}`],
    ...(m.isInternational ? [['Items', m.items.filter((i) => i.description).map((i) => `${i.quantity} × ${i.description} @ ${i.unitValue}`).join('\n') || '—'] as [string, string]] : []),
    ...(m.reference ? [['Reference', m.reference] as [string, string]] : []),
  ]
  return (
    <section data-testid="form-assist-review" className="rounded-xl border border-[#cdbf9f] bg-white">
      <h3 className="border-b border-[#efe7d6] px-3 py-2 text-[12px] font-semibold text-[#1f150c]">Review before generating</h3>
      <dl className="divide-y divide-[#f4eede] text-[11.5px]">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[100px_1fr] gap-2 px-3 py-1.5">
            <dt className="text-[#8a7650]">{k}</dt>
            <dd className="whitespace-pre-line text-[#1f150c]">{v}</dd>
          </div>
        ))}
      </dl>
      {blockedReason && <p className="px-3 pb-1 pt-2 text-[11px] text-[#8a2c17]">{blockedReason}</p>}
      <div className="flex justify-end gap-2 px-3 py-2">
        <button type="button" className={BTN_GHOST_SM} onClick={onEdit}>Make changes</button>
        <button
          type="button"
          data-testid="form-assist-confirm"
          className={BTN_PRIMARY_SM}
          disabled={!!blockedReason || m.submitting}
          onClick={() => void m.submit()}
        >
          {m.submitting ? 'Generating…' : 'Confirm & generate label'}
        </button>
      </div>
    </section>
  )
}
