import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { resolveGateway } from '@/lib/payments/gateway'
import { isPaypalSupportedCurrency } from '@/lib/currency'
import { getAccessToken, createOrder } from '@/lib/payments/paypal-client'
import { resolveWhopGateway } from '@/lib/payments/whop-gateway'
import { createCheckoutConfiguration, WHOP_ORDER_METADATA_KEY } from '@/lib/payments/whop-client'
import { resolveBaseUrl } from '@/lib/payments/site-url'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { isUuid } from '@/lib/payments/checkout-tracking'
import { URGENCY_GIFT_FIELD, resolveEarnedUrgencyGift } from '@/lib/payments/urgency-gift'
import { fromCents, loadOrderBumps, toCents, type ResolvedOrderBump } from '@/lib/payments/order-bumps'
import type { PaymentFormField, PaymentTransactionLineItem } from '@/types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
  }
  return _adminClient
}

interface OrderBody {
  slug: string
  link_code?: string
  field_values: Record<string, string>
  /** Payer-entered amount — only honoured when `amount_type === 'variable'` and no link override applies. */
  amount?: number
  /** Chosen product's id — required when `amount_type === 'product_list'`. */
  product_id?: string
  /** `checkout_sessions` row opened by the page on load — linked to the transaction for the checkout funnel. */
  checkout_session_id?: string
  /** Ticked order bumps (`payment_order_bumps.id`, migration 061) — only ids, never prices: each one is re-validated against this form and priced server-side. */
  bump_ids?: string[]
  /** Which gateway the buyer chose; anything but 'whop' is PayPal, as it always was. */
  gateway?: 'paypal' | 'whop'
}

/**
 * POST /api/public/payments/orders
 *
 * Creates the PayPal order server-side (public route — no session).
 * The amount is ALWAYS resolved here from the form/link, never
 * trusted from the request body except for the one case where the
 * form explicitly allows a payer-chosen amount (`amount_type ===
 * 'variable'`), and even then it's floored at `min_amount`. Records
 * a `payment_transactions` row in `status: 'created'` before
 * returning, carrying the `send_automation` flag the merchant fixed
 * when the form/link was set up — the capture step and the webhook
 * both read it from there rather than re-deriving it.
 */
export async function POST(request: Request) {
  const db = supabaseAdmin()
  const body = (await request.json().catch(() => null)) as OrderBody | null
  if (!body?.slug || !body.field_values) {
    return NextResponse.json({ error: 'slug and field_values are required' }, { status: 400 })
  }

  const { data: form, error: formErr } = await db
    .from('payment_forms')
    .select('*')
    .eq('slug', body.slug)
    .eq('status', 'published')
    .maybeSingle()
  if (formErr || !form) {
    return NextResponse.json({ error: 'This payment form is not available' }, { status: 404 })
  }

  let link: { id: string; send_automation: boolean; amount_override: number | null } | null = null
  if (body.link_code) {
    const { data: linkRow } = await db
      .from('payment_links')
      .select('id, send_automation, amount_override, status, expires_at')
      .eq('form_id', form.id)
      .eq('code', body.link_code)
      .maybeSingle()
    if (
      linkRow &&
      linkRow.status === 'active' &&
      (!linkRow.expires_at || new Date(linkRow.expires_at) > new Date())
    ) {
      link = linkRow
    }
  }

  // Required-field validation, server-side — the public checkout
  // page also enforces this, but it's a public POST body so nothing
  // client-side is trustworthy.
  const fields = form.fields as PaymentFormField[]
  for (const field of fields) {
    if (field.required && !body.field_values[field.id]?.trim()) {
      return NextResponse.json({ error: `${field.label} is required` }, { status: 400 })
    }
  }

  const rawPhone = body.field_values['whatsapp_phone'] ?? ''
  const normalizedPhone = normalizePhone(rawPhone)
  if (!normalizedPhone) {
    return NextResponse.json({ error: 'A valid WhatsApp number is required' }, { status: 400 })
  }

  // Resolve the amount — this is the one place a tampered request
  // body could try to under-pay, so every branch is server-computed.
  let amount: number
  let productName: string | null = null
  if (link?.amount_override != null) {
    amount = link.amount_override
  } else if (form.amount_type === 'fixed') {
    if (form.amount == null) {
      return NextResponse.json({ error: 'This form has no amount configured' }, { status: 400 })
    }
    amount = form.amount
  } else if (form.amount_type === 'variable') {
    const payerAmount = Number(body.amount)
    const floor = form.min_amount ?? 0
    if (!Number.isFinite(payerAmount) || payerAmount < floor) {
      return NextResponse.json({ error: `Amount must be at least ${floor} ${form.currency}` }, { status: 400 })
    }
    amount = payerAmount
  } else if (form.amount_type === 'product_list') {
    const products = (form.products ?? []) as { id: string; name: string; price: number }[]
    const product = products.find((p) => p.id === body.product_id)
    if (!product) {
      return NextResponse.json({ error: 'Please choose a product' }, { status: 400 })
    }
    amount = product.price
    productName = product.name
  } else {
    return NextResponse.json({ error: 'This form type is not supported yet' }, { status: 400 })
  }

  // Order bumps — the buyer's request only says WHICH bumps were
  // ticked; whether each is still active/eligible and what it costs
  // comes from `loadOrderBumps`, the same resolver the checkout page
  // rendered them from. An id that isn't one of this form's eligible
  // bumps is rejected outright rather than silently dropped, so the
  // buyer is never charged a different total than the one on screen.
  const requestedBumpIds = new Set(Array.isArray(body.bump_ids) ? body.bump_ids : [])
  let selectedBumps: ResolvedOrderBump[] = []
  if (requestedBumpIds.size > 0) {
    const eligible = await loadOrderBumps(db, form)
    selectedBumps = eligible.filter((b) => requestedBumpIds.has(b.id))
    if (selectedBumps.length !== requestedBumpIds.size) {
      return NextResponse.json(
        { error: 'One of the selected add-ons is no longer available — please reload the page' },
        { status: 400 },
      )
    }
  }
  const mainAmount = amount
  const totalCents = toCents(mainAmount) + selectedBumps.reduce((sum, b) => sum + toCents(b.price), 0)
  amount = totalCents / 100

  const useWhop = body.gateway === 'whop'
  const gateway = useWhop ? null : await resolveGateway(db, form.account_id)
  const whopGateway = useWhop ? await resolveWhopGateway(db, form.account_id) : null
  // Checked here too: a page opened before the merchant switched a
  // gateway off still has its button on screen.
  if (useWhop ? !whopGateway?.enabled : !gateway?.enabled || !isPaypalSupportedCurrency(form.currency)) {
    return NextResponse.json(
      { error: 'This payment method is not available right now — please reload the page' },
      { status: 400 },
    )
  }

  // Resolve the exact item name/description PayPal will show on its
  // notification email and the payer's receipt — the actual
  // book/resource being sold, never a generic "Payment" line. A
  // `product_list` pick wins (it's the most specific), then a linked
  // Producto (migration 054), falling back to the bare form name for
  // a standalone form with neither.
  let itemName = form.name
  let itemDescription: string | undefined
  if (productName) {
    itemName = productName
  } else if (form.product_id) {
    const { data: productRow } = await db
      .from('payment_products')
      .select('name, description')
      .eq('id', form.product_id)
      .maybeSingle()
    if (productRow) {
      itemName = productRow.name
      itemDescription = productRow.description ?? undefined
    }
  }

  let orderId: string
  let whopCheckout: { id: string; purchase_url: string; return_url: string; environment: string } | null = null
  if (whopGateway) {
    orderId = `whop_${crypto.randomUUID()}`
    const returnUrl = `${resolveBaseUrl(request)}/pay/whop-return?order=${orderId}&slug=${encodeURIComponent(body.slug)}`
    try {
      const checkout = await createCheckoutConfiguration({
        environment: whopGateway.environment,
        apiKey: whopGateway.apiKey,
        companyId: whopGateway.companyId,
        currency: form.currency,
        amount: totalCents / 100,
        title: selectedBumps.length > 0 ? `${itemName} + ${selectedBumps.length}` : itemName,
        metadata: { [WHOP_ORDER_METADATA_KEY]: orderId },
        redirectUrl: returnUrl,
      })
      whopCheckout = {
        id: checkout.id,
        purchase_url: checkout.purchase_url,
        return_url: returnUrl,
        environment: whopGateway.environment,
      }
    } catch (err) {
      console.error('[public/payments/orders POST] Whop checkout failed:', err instanceof Error ? err.message : err)
      return NextResponse.json({ error: 'Could not start the payment — please try again' }, { status: 502 })
    }
  } else try {
    const { accessToken } = await getAccessToken(gateway!)
    const order = await createOrder({
      accessToken,
      environment: gateway!.environment,
      currency: form.currency,
      amount: fromCents(totalCents),
      referenceId: crypto.randomUUID(),
      description: productName ? `${form.name} — ${productName}` : form.name,
      itemName,
      itemDescription,
      extraItems: selectedBumps.map((b) => ({ name: b.itemName, amount: fromCents(toCents(b.price)) })),
    })
    orderId = order.id
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown PayPal error'
    console.error('[public/payments/orders POST] createOrder failed:', message)
    return NextResponse.json({ error: 'Could not start the payment — please try again' }, { status: 502 })
  }

  const lineItems: PaymentTransactionLineItem[] = [
    { kind: 'main', form_id: form.id, name: itemName, amount: mainAmount },
    ...selectedBumps.map((b) => ({
      kind: 'bump' as const,
      form_id: b.bumpFormId,
      bump_id: b.id,
      name: b.itemName,
      amount: b.price,
    })),
  ]

  // Urgency gift — earned when "Pagar" is pressed before the buyer's
  // countdown ran out. Decided now (not at capture) so a slow gateway
  // confirmation never costs the gift. Best-effort: a failed lookup
  // only means no gift, never a failed payment.
  const earnedGift = await resolveEarnedUrgencyGift(db, form, {
    checkoutSessionId: body.checkout_session_id,
    phone: rawPhone,
  }).catch((err: unknown) => {
    console.error('[public/payments/orders POST] urgency gift check failed:', err)
    return null
  })
  // The gift marker is server-set only — a value smuggled in through the
  // public body is dropped, so nobody can pick an automation to run.
  const { [URGENCY_GIFT_FIELD]: _ignoredGift, ...buyerFieldValues } = body.field_values
  void _ignoredGift
  const fieldValues: Record<string, string> = {
    ...buyerFieldValues,
    ...(productName ? { _product_name: productName } : {}),
    ...(earnedGift ? { [URGENCY_GIFT_FIELD]: earnedGift } : {}),
  }

  const { data: txnRow, error: insertErr } = await db.from('payment_transactions').insert({
    account_id: form.account_id,
    form_id: form.id,
    link_id: link?.id ?? null,
    paypal_order_id: orderId,
    // Only set for Whop: PayPal orders rely on the column default, so
    // they keep working even before migration 073 reaches a database.
    ...(whopGateway ? { gateway: 'whop' } : {}),
    status: 'created',
    amount,
    line_items: lineItems,
    currency: form.currency,
    whatsapp_phone: rawPhone,
    form_field_values: fieldValues,
    send_automation: link ? link.send_automation : form.send_automation_default,
  }).select('id').single()
  if (insertErr) {
    console.error('[public/payments/orders POST] failed to record transaction:', insertErr)
    return NextResponse.json({ error: 'Could not start the payment — please try again' }, { status: 500 })
  }

  // Funnel tracking — best-effort, never blocks the payment. Linking
  // the transaction lets `finalizePaymentTransaction` mark the
  // session 'completed'; scoped to this form so a forged id can't
  // touch another merchant's session.
  if (isUuid(body.checkout_session_id) && txnRow) {
    const now = new Date().toISOString()
    const { data: session } = await db
      .from('checkout_sessions')
      .select('id, initiate_checkout_at')
      .eq('id', body.checkout_session_id)
      .eq('form_id', form.id)
      .neq('status', 'completed')
      .maybeSingle()
    if (session) {
      const { error: sessionErr } = await db
        .from('checkout_sessions')
        .update({
          transaction_id: txnRow.id,
          status: 'initiated',
          initiate_checkout_at: session.initiate_checkout_at ?? now,
          last_activity_at: now,
        })
        .eq('id', session.id)
      if (sessionErr) {
        console.error('[public/payments/orders POST] failed to link checkout session:', sessionErr)
      }
    }
  }

  return NextResponse.json({ order_id: orderId, ...(whopCheckout ? { whop: whopCheckout } : {}) })
}
