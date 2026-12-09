import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { FiArrowUp, FiCheck, FiClock, FiEdit, FiEdit2, FiEye, FiX, FiZap } from 'react-icons/fi'
import IconButton from '../ui/IconButton'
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

// Same look as the Shipmate panel, which docks in the same place.
const HEAD_BTN = 'rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-[#1f150c] disabled:cursor-not-allowed disabled:opacity-40'
const SEND = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#1f150c] text-[#f4eede] transition hover:bg-[#412d15] disabled:cursor-not-allowed disabled:bg-[#dcd4c4]'
const CHOICE = 'self-start rounded-full border border-slate-200 bg-white px-3 py-1.5 text-left text-[12.5px] text-slate-700 transition hover:border-[#5b3fd1] hover:text-[#5b3fd1]'
/** A history suggestion: one tap fills a whole group of fields. */
const SUGGESTION = 'flex items-start gap-2 rounded-xl border border-[#e3d9c4] bg-white px-3 py-2 text-left text-[12.5px] leading-snug text-[#1f150c] transition hover:border-[#5b3fd1] hover:bg-[#fbfaff]'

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

  // A history suggestion carries its own server-built values: fill them now,
  // then tell the assistant once the form has re-rendered, so the snapshot it
  // gets already holds them. A plain choice goes back as a message and the
  // server-checked patch sets it.
  const pendingSend = useRef<string | null>(null)
  const [pickSeq, setPickSeq] = useState(0)
  useEffect(() => {
    const text = pendingSend.current
    if (text == null) return
    pendingSend.current = null
    void send(text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickSeq])

  const pick = (c: FormAssistTurn['choices'][number]) => {
    if (c.patch) {
      const filled = m.applyAssistPatch(c.patch)
      if (filled.length) flash(filled)
      pendingSend.current = `Use this: ${c.label}`
      setPickSeq((n) => n + 1)
      return
    }
    void send(`I picked ${c.label} (${c.field} = ${c.value}).`)
  }

  /** Clear the conversation (the form keeps what was filled) and let the assistant start again. */
  const restart = () => {
    setMsgs([])
    setStep('SHIPMENT')
    setReady(false)
    pendingSend.current = ''
    setPickSeq((n) => n + 1)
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
      aria-label="Fill with AI"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-slate-200 bg-white shadow-[-12px_0_28px_-20px_rgba(31,21,12,0.35)] print:hidden sm:w-[var(--shipmate-w,380px)] sm:max-w-[calc(100vw-4rem)]"
    >
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-dashed border-slate-300 px-4">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#f3f0ff] text-[#5b3fd1]">
          <FiZap className="h-4 w-4" aria-hidden="true" />
        </span>
        <h2 className="ml-1.5 text-[14px] font-bold text-[#1f150c]">Fill with AI</h2>
        <span className="ml-auto" />
        <IconButton
          label="Start over"
          icon={<FiEdit className="h-4 w-4" />}
          disabled={busy || msgs.length === 0}
          onClick={restart}
          className={HEAD_BTN}
        />
        <IconButton label="Close Fill with AI" icon={<FiX className="h-4 w-4" />} onClick={onClose} className={HEAD_BTN} />
      </header>

      <ol className="flex shrink-0 gap-1 border-b border-slate-100 px-4 py-2.5" aria-label="Steps">
        {ASSIST_STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            className={`flex flex-1 items-center justify-center rounded-full px-1 py-1 text-[10.5px] font-semibold ${
              i < stepIdx ? 'bg-[#f3f0ff] text-[#5b3fd1]' : s === step ? 'bg-[#5b3fd1] text-white' : 'bg-slate-100 text-slate-500'
            }`}
          >
            {i < stepIdx ? <FiCheck className="h-3 w-3" aria-label={`${STEP_LABEL[s]} done`} /> : STEP_LABEL[s]}
          </li>
        ))}
      </ol>

      <div ref={listRef} role="log" aria-label="Conversation" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="flex min-h-full flex-col gap-4 px-4 py-4">
          {msgs.map((x, i) => x.kind === 'user' ? (
            <p key={i} className="max-w-[88%] self-end whitespace-pre-wrap rounded-2xl rounded-br-sm bg-[#1f150c] px-3.5 py-2 text-[13.5px] leading-relaxed text-[#f4eede]">
              {x.text}
            </p>
          ) : x.kind === 'error' ? (
            <p key={i} role="alert" className="rounded-xl border border-[#f0c9c0] bg-[#fdf1ee] px-3 py-2 text-[12.5px] text-[#8a2c17]">{x.text}</p>
          ) : (
            <div key={i} className="flex flex-col gap-1.5">
              <p className="text-[11px] font-semibold text-[#5b3fd1]">Fill with AI</p>
              <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-[#1f150c]">{x.text}</p>
              {x.filled.length > 0 && (
                <p className="flex items-start gap-1 text-[11.5px] text-slate-500">
                  <FiEdit2 className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>Filled: {x.filled.map(labelOf).join(', ')}</span>
                </p>
              )}
              {x === lastAi && x.choices.length > 0 && !busy && (
                <div className="mt-1 flex flex-col gap-1.5">
                  {x.choices.map((c) => (
                    <button
                      key={`${c.field}:${c.value}`}
                      type="button"
                      onClick={() => pick(c)}
                      className={c.patch ? SUGGESTION : CHOICE}
                    >
                      {c.patch ? <FiClock className="h-3.5 w-3.5 shrink-0 text-[#5b3fd1]" aria-hidden="true" /> : null}
                      <span className="min-w-0">{c.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}

          {busy ? (
            <p role="status" className="flex items-center gap-2 text-[12.5px] text-slate-500">
              <span className="flex items-center gap-1" aria-hidden="true">
                {[0, 150, 300].map((delay) => (
                  <span
                    key={delay}
                    style={{ animationDelay: `${delay}ms` }}
                    className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#5b3fd1] motion-reduce:animate-none"
                  />
                ))}
              </span>
              Thinking
            </p>
          ) : null}

          {ready && !busy && <ReviewCard m={m} blockedReason={generateBlockedReason} onEdit={() => setReady(false)} />}
        </div>
      </div>

      <div className="shrink-0 px-4 pb-3">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (input.trim()) void send(input)
          }}
          className="rounded-2xl border border-slate-300 bg-white shadow-sm focus-within:border-[#5b3fd1] focus-within:ring-[3px] focus-within:ring-[#f3f0ff]"
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
            disabled={busy}
            aria-label="Message the assistant"
            placeholder="Answer, or say what to change"
            className="field-sizing-content block max-h-40 min-h-[22px] w-full resize-none bg-transparent px-3.5 pt-3 text-[13.5px] leading-snug text-[#1f150c] outline-none placeholder:text-slate-400"
          />
          <div className="flex items-center gap-2 px-2.5 pb-2.5 pt-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-slate-100 px-2 py-1 text-[11px] text-slate-600">
              <FiEye className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">Fills New Shipment</span>
            </span>
            <span className="ml-auto" />
            <IconButton
              type="submit"
              label="Send"
              icon={<FiArrowUp className="h-4 w-4" />}
              disabled={busy || !input.trim()}
              className={SEND}
            />
          </div>
        </form>
        <p className="mt-1.5 text-center text-[10.5px] text-slate-400">Nothing is generated until you confirm</p>
      </div>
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
