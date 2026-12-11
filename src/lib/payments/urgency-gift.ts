import type { PaymentFormDesign } from '@/types'
import { findExistingContact } from '@/lib/contacts/dedupe'
import { urgencyDurationSeconds } from './checkout-limits'
import { isUuid, sanitizeTelefono } from './checkout-tracking'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabase = any

// ============================================================
// Urgency countdown + gift ("¡Adquiere tu regalo!").
//
// The countdown on the checkout starts the FIRST time a buyer opens
// that offer — kept server-side as the earliest `checkout_sessions`
// row (migration 060) for the same contact or phone, so it keeps
// running across reloads, browsers and devices instead of restarting.
//
// When the design names a `gift_automation_id`, a buyer who presses
// "Pagar" before the countdown hits 0 gets that automation (the gift
// delivery) on top of the offer's own one once the payment completes.
// The decision is taken when the order is created, server-side, and
// stashed on the transaction (`_urgency_gift_automation_id` in
// `form_field_values`, like `_product_name`), so a slow gateway
// confirmation never costs the buyer the gift.
// ============================================================

/** Field on `payment_transactions.form_field_values` carrying the earned gift's automation. */
export const URGENCY_GIFT_FIELD = '_urgency_gift_automation_id'

/** Slack for the buyer's last seconds (clicking "Pagar" right at 00:00:01). */
export const URGENCY_GIFT_GRACE_SECONDS = 60

interface FormDesignSource {
  design?: PaymentFormDesign | null
  skin_id?: string | null
}

/** The design the public checkout actually renders: the linked skin's, else the form's own. */
export async function loadEffectiveDesign(db: AnySupabase, form: FormDesignSource): Promise<PaymentFormDesign> {
  if (form.skin_id) {
    const { data } = await db.from('payment_skins').select('design').eq('id', form.skin_id).maybeSingle()
    return (data?.design ?? {}) as PaymentFormDesign
  }
  return (form.design ?? {}) as PaymentFormDesign
}

/** Countdown length in seconds when the urgency block is on, else 0. */
export function activeUrgencySeconds(design: PaymentFormDesign | null | undefined): number {
  if (!design?.urgency?.enabled) return 0
  return urgencyDurationSeconds(design.urgency)
}

/** Seconds left on a countdown of `durationSeconds` that started at `startedAt`. Never negative. */
export function urgencyRemainingSeconds(durationSeconds: number, startedAt: Date, now: number = Date.now()): number {
  const left = Math.round((startedAt.getTime() + durationSeconds * 1000 - now) / 1000)
  return Math.max(0, Math.min(durationSeconds, left))
}

/**
 * When this buyer first opened this offer: the earliest checkout
 * session of the form that matches any of the given contact ids or
 * phones (digits). Null when nothing matches.
 */
export async function firstCheckoutViewAt(
  db: AnySupabase,
  formId: string,
  who: { contactIds: (string | null | undefined)[]; phones: (string | null | undefined)[] },
): Promise<Date | null> {
  const contactIds = [...new Set(who.contactIds.filter(isUuid))]
  const phones = [...new Set(who.phones.map((p) => sanitizeTelefono(p ?? undefined)).filter((p): p is string => !!p))]
  const filters = [
    ...(contactIds.length ? [`contact_id.in.(${contactIds.join(',')})`] : []),
    ...(phones.length ? [`telefono.in.(${phones.join(',')})`] : []),
  ]
  if (filters.length === 0) return null
  const { data } = await db
    .from('checkout_sessions')
    .select('page_view_at')
    .eq('form_id', formId)
    .or(filters.join(','))
    .order('page_view_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  return data?.page_view_at ? new Date(data.page_view_at) : null
}

/**
 * Seconds left on the countdown for the buyer behind a checkout
 * session, or null when the offer has no countdown / the session
 * isn't this form's.
 */
export async function remainingForSession(db: AnySupabase, sessionId: string): Promise<number | null> {
  if (!isUuid(sessionId)) return null
  const { data: session } = await db
    .from('checkout_sessions')
    .select('form_id, contact_id, telefono, page_view_at')
    .eq('id', sessionId)
    .maybeSingle()
  if (!session?.form_id) return null
  const { data: form } = await db
    .from('payment_forms')
    .select('design, skin_id')
    .eq('id', session.form_id)
    .maybeSingle()
  if (!form) return null
  const duration = activeUrgencySeconds(await loadEffectiveDesign(db, form))
  if (duration <= 0) return null
  const first =
    (await firstCheckoutViewAt(db, session.form_id, {
      contactIds: [session.contact_id],
      phones: [session.telefono],
    })) ?? new Date(session.page_view_at)
  return urgencyRemainingSeconds(duration, first)
}

/**
 * At order creation: the gift automation this buyer has earned, or
 * null. Earned = the offer's design has the countdown on with a gift
 * automation, and the buyer's first visit + countdown (+ a short
 * grace) hasn't passed yet. The buyer is matched by the checkout
 * session's contact/phone and by the WhatsApp number they typed.
 */
export async function resolveEarnedUrgencyGift(
  db: AnySupabase,
  form: { id: string; account_id: string; design?: PaymentFormDesign | null; skin_id?: string | null },
  args: { checkoutSessionId?: string; phone: string },
): Promise<string | null> {
  const design = await loadEffectiveDesign(db, form)
  const giftAutomationId = design.urgency?.gift_automation_id
  const duration = activeUrgencySeconds(design)
  if (!isUuid(giftAutomationId) || duration <= 0) return null

  let session: { contact_id: string | null; telefono: string | null; page_view_at: string } | null = null
  if (isUuid(args.checkoutSessionId)) {
    const { data } = await db
      .from('checkout_sessions')
      .select('contact_id, telefono, page_view_at')
      .eq('id', args.checkoutSessionId)
      .eq('form_id', form.id)
      .maybeSingle()
    session = data ?? null
  }
  const typedContact = await findExistingContact(db, form.account_id, args.phone).catch(() => null)

  const first =
    (await firstCheckoutViewAt(db, form.id, {
      contactIds: [session?.contact_id, typedContact?.id],
      phones: [session?.telefono, args.phone],
    })) ?? (session ? new Date(session.page_view_at) : null)
  // No visit on record at all (tracking blocked): the buyer is on the
  // page right now, so their countdown can't have run out yet.
  if (!first) return giftAutomationId

  const deadline = first.getTime() + (duration + URGENCY_GIFT_GRACE_SECONDS) * 1000
  return Date.now() <= deadline ? giftAutomationId : null
}
