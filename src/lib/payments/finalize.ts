import { findOrCreatePaymentContact, resolveAttributedUserId } from './contact'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { sendEmail } from '@/lib/email/resend-client'
import { customerReceiptEmailHtml, merchantNotificationEmailHtml } from './emails'
import { generateReceiptPdf } from './receipt-pdf'
import { URGENCY_GIFT_FIELD } from './urgency-gift'
import type { PaymentTransactionLineItem } from '@/types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabase = any

export interface FinalizePaymentArgs {
  transactionId: string
  accountId: string
  payerName: string | null
  payerEmail: string | null
  captureId: string | null
}

/**
 * The single place a payment transitions from "approved by PayPal"
 * to "done": marks the transaction `completed`, resolves/creates the
 * WhatsApp contact, dispatches the `payment_received` automation
 * (only when `send_automation` is true), and — best-effort, never
 * blocking the response — emails the buyer a receipt and alerts the
 * merchant.
 *
 * Both `POST /api/public/payments/orders/[orderId]/capture` (the
 * primary path) and `POST /api/payments/paypal/webhook` (the
 * backstop) call this after confirming PayPal's own status is
 * `COMPLETED` — this used to be duplicated between the two routes;
 * consolidating here is what keeps the "only email once" /
 * "only dispatch the automation once" guarantees in one place
 * instead of two copies that could drift.
 *
 * Idempotent at two levels: re-entering with an already-`completed`
 * transaction is a no-op, and `receipt_sent_at` gates the email step
 * independently so a retry after an email-send failure doesn't also
 * re-dispatch the automation.
 */
export async function finalizePaymentTransaction(
  db: AnySupabase,
  args: FinalizePaymentArgs,
): Promise<void> {
  const { data: txn } = await db
    .from('payment_transactions')
    .select('*')
    .eq('id', args.transactionId)
    .maybeSingle()
  if (!txn) return
  if (txn.status === 'completed') return

  // Only the caller that actually flips the status continues, so two
  // simultaneous arrivals (Whop's return page and webhook usually land
  // together) can't both send the receipt and run the automation.
  const { data: claimed } = await db
    .from('payment_transactions')
    .update({
      status: 'completed',
      paypal_capture_id: args.captureId ?? txn.paypal_capture_id,
      payer_name: args.payerName ?? txn.payer_name,
      payer_email: args.payerEmail ?? txn.payer_email,
    })
    .eq('id', txn.id)
    .neq('status', 'completed')
    .select('id')
  if (!claimed?.length) return

  // Checkout funnel (migration 060) — best-effort, never blocks the
  // receipt/automation steps below.
  const completedAt = new Date().toISOString()
  const { error: sessionErr } = await db
    .from('checkout_sessions')
    .update({ status: 'completed', completed_at: completedAt, last_activity_at: completedAt })
    .eq('transaction_id', txn.id)
  if (sessionErr) {
    console.error('[payments/finalize] failed to mark checkout session completed:', sessionErr)
  }

  const [{ data: form }, { data: account }, { data: gatewayConfig }] = await Promise.all([
    db
      .from('payment_forms')
      .select('name, automation_id, created_by')
      .eq('id', txn.form_id)
      .maybeSingle(),
    db.from('accounts').select('name').eq('id', args.accountId).maybeSingle(),
    db
      .from('payment_gateway_credentials')
      .select('notification_email, extra_notification_emails')
      .eq('account_id', args.accountId)
      .maybeSingle(),
  ])

  const fieldValues = (txn.form_field_values ?? {}) as Record<string, string>
  const buyerName = fieldValues['name'] ?? args.payerName ?? ''
  const buyerEmail = fieldValues['email'] ?? args.payerEmail ?? null
  // Prefer the chosen product's name (product_list forms) over the
  // form's own name for anything customer-facing — see the
  // `_product_name` field `POST /api/public/payments/orders` stashes
  // in `form_field_values` alongside the real captured fields.
  const mainLabel = fieldValues['_product_name'] || form?.name || 'Payment'
  // Order bumps (migration 061) ride on the same transaction — name
  // them on the receipt/notification too, not just the main offer. An
  // upsell/downsell purchase (migration 063) is its own transaction
  // whose `form_id` is the step's FIRST offer; any further offers of the
  // step are extra lines here, delivered exactly like bumps.
  const lineItems = (txn.line_items ?? []) as PaymentTransactionLineItem[]
  const extraLines = lineItems.filter((l) => l.kind !== 'main' && l.form_id !== txn.form_id)
  const itemLabel = txn.funnel_step
    ? lineItems.map((l) => l.name).join(' + ') || mainLabel
    : [mainLabel, ...extraLines.map((l) => l.name)].join(' + ')

  let contactId: string | null = null
  if (txn.whatsapp_phone && form) {
    const attributedUserId = await resolveAttributedUserId(db, args.accountId, form.created_by)
    if (attributedUserId) {
      const outcome = await findOrCreatePaymentContact(
        db,
        args.accountId,
        attributedUserId,
        txn.whatsapp_phone,
        buyerName,
      )
      contactId = outcome?.contact.id ?? null
    }
  }

  // `form?.automation_id` — not just `txn.send_automation` — gates
  // this: a form with "No automation" selected must deliver nothing,
  // not fall back to every payment_received automation on the
  // account (that was the bug — see `automationId` on
  // `runAutomationsForTrigger`).
  if (txn.send_automation && contactId && form?.automation_id) {
    await runAutomationsForTrigger({
      accountId: args.accountId,
      triggerType: 'payment_received',
      contactId,
      automationId: form.automation_id,
      context: {
        vars: {
          amount: String(txn.amount),
          currency: txn.currency,
          order_id: txn.paypal_order_id,
          payer_name: buyerName,
          payer_email: buyerEmail ?? '',
        },
      },
    })
    await db
      .from('payment_transactions')
      .update({
        automation_dispatched_at: new Date().toISOString(),
        automation_id: form.automation_id,
      })
      .eq('id', txn.id)
  }

  // Each ticked order bump (and each extra offer of an upsell/downsell
  // bundle) delivers through ITS OWN offer's automation, exactly as if
  // that offer had been bought on its own — same `send_automation` gate
  // as the main offer above. An automation shared with the main offer
  // (or another line) only runs once.
  const dispatched = new Set<string>(form?.automation_id ? [form.automation_id] : [])
  if (txn.send_automation && contactId && extraLines.length > 0) {
    const { data: bumpForms } = await db
      .from('payment_forms')
      .select('id, automation_id')
      .in('id', extraLines.map((l) => l.form_id))
    for (const bumpForm of bumpForms ?? []) {
      if (!bumpForm.automation_id || dispatched.has(bumpForm.automation_id)) continue
      dispatched.add(bumpForm.automation_id)
      const line = extraLines.find((l) => l.form_id === bumpForm.id)
      try {
        await runAutomationsForTrigger({
          accountId: args.accountId,
          triggerType: 'payment_received',
          contactId,
          automationId: bumpForm.automation_id,
          context: {
            vars: {
              amount: String(line?.amount ?? txn.amount),
              currency: txn.currency,
              order_id: txn.paypal_order_id,
              payer_name: buyerName,
              payer_email: buyerEmail ?? '',
            },
          },
        })
      } catch (err) {
        // One bump's delivery failing must not block the receipt below.
        console.error('[payments/finalize] order bump automation failed:', err)
      }
    }
  }

  // Urgency gift: the buyer pressed "Pagar" before their countdown ran
  // out (decided and stashed server-side at order creation — see
  // `src/lib/payments/urgency-gift.ts`). Same gates as the offer's own
  // delivery; never twice if it's already one of the automations above.
  const giftAutomationId = fieldValues[URGENCY_GIFT_FIELD]
  if (txn.send_automation && contactId && giftAutomationId && !dispatched.has(giftAutomationId)) {
    dispatched.add(giftAutomationId)
    try {
      await runAutomationsForTrigger({
        accountId: args.accountId,
        triggerType: 'payment_received',
        contactId,
        automationId: giftAutomationId,
        context: {
          vars: {
            amount: '0',
            currency: txn.currency,
            order_id: txn.paypal_order_id,
            payer_name: buyerName,
            payer_email: buyerEmail ?? '',
          },
        },
      })
    } catch (err) {
      console.error('[payments/finalize] urgency gift automation failed:', err)
    }
  }

  if (!txn.receipt_sent_at) {
    try {
      if (buyerEmail) {
        const receiptNumber = args.captureId ?? txn.paypal_order_id
        const pdf = await generateReceiptPdf({
          businessName: account?.name ?? 'Receipt',
          receiptNumber,
          date: new Date(),
          itemDescription: itemLabel,
          amount: Number(txn.amount),
          currency: txn.currency,
          buyerName,
          buyerEmail,
          buyerPhone: txn.whatsapp_phone,
        })
        await sendEmail({
          to: buyerEmail,
          subject: `Payment receipt — ${itemLabel}`,
          html: customerReceiptEmailHtml({
            businessName: account?.name ?? '',
            buyerName,
            formName: itemLabel,
            amount: Number(txn.amount),
            currency: txn.currency,
          }),
          attachments: [{ filename: `receipt-${receiptNumber}.pdf`, content: pdf }],
        })
      }
      // Each gateway card has its own alert addresses, up to three each.
      let merchantEmails: string[] = [
        ...(gatewayConfig?.notification_email ? [gatewayConfig.notification_email] : []),
        ...(gatewayConfig?.extra_notification_emails ?? []),
      ]
      if (txn.gateway === 'whop') {
        const { data: whopConfig } = await db
          .from('whop_gateway_credentials')
          .select('notification_emails')
          .eq('account_id', args.accountId)
          .maybeSingle()
        merchantEmails = whopConfig?.notification_emails ?? []
      }
      // Separately, so one bad address doesn't cost the others their alert.
      const merchantAlerts = await Promise.allSettled(
        merchantEmails.map((to) =>
          sendEmail({
            to,
            subject: `New payment received — ${itemLabel}`,
            html: merchantNotificationEmailHtml({
              formName: itemLabel,
              amount: Number(txn.amount),
              currency: txn.currency,
              buyerName,
              buyerPhone: txn.whatsapp_phone,
            }),
          }),
        ),
      )
      for (const alert of merchantAlerts) {
        if (alert.status === 'rejected' || !alert.value.ok) {
          console.error('[payments/finalize] merchant alert failed:', alert.status === 'rejected' ? alert.reason : alert.value.error)
        }
      }
      await db
        .from('payment_transactions')
        .update({ receipt_sent_at: new Date().toISOString() })
        .eq('id', txn.id)
    } catch (err) {
      // Never fail the payment over an email — surfaces in logs only.
      console.error('[payments/finalize] email dispatch failed:', err)
    }
  }
}
