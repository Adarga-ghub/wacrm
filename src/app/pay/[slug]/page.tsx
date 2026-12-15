import { redirect } from "next/navigation"
import { loadPublicPaymentForm } from "@/lib/payments/public-form"
import { resolveRenamedSlug } from "@/lib/payments/slug-history"
import { CheckoutPage } from "./checkout-page"
import { supabaseAdmin } from "@/lib/payments/admin-db"
import { isDiscountExpiredFor } from "@/lib/payments/discount-expiry"

// ============================================================
// /pay/[slug] — server half of the public checkout.
//
// Loads the form here and hands it to the client checkout
// (`./checkout-page.tsx`), so the first HTML response already
// contains the rendered checkout. Before, the browser had to download
// and start the page's JS, then request the form from the API, and
// only then draw it — several seconds on a mid-range phone. While this
// load runs, `loading.tsx` is streamed first, so the buyer still sees
// the loading screen immediately.
// ============================================================

export default async function PublicPaymentFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { slug } = await params

  let initialForm
  try {
    initialForm = await loadPublicPaymentForm(slug)
  } catch (error) {
    // Leave it `undefined` — the client falls back to fetching it.
    console.error("[pay/[slug]] server-side form load failed:", error)
  }

  // An edited link (migration 068): the old slug sends the buyer to the
  // offer's current one, keeping the query (`?l=` tracking code…). A
  // temporary redirect, so browsers don't cache it if the link is
  // edited again later.
  if (initialForm === null) {
    let renamedTo: string | null = null
    try {
      renamedTo = await resolveRenamedSlug(slug)
    } catch (error) {
      console.error("[pay/[slug]] old-slug lookup failed:", error)
    }
    if (renamedTo) {
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(await searchParams)) {
        for (const v of Array.isArray(value) ? value : value != null ? [value] : []) query.append(key, v)
      }
      const qs = query.toString()
      redirect(`/pay/${renamedTo}${qs ? `?${qs}` : ""}`)
    }
  }

  // Descuento vencido para ESTE contacto (botón % del Inbox → "Desactivar
  // oferta"): solo se revisa al ABRIR la página. A quien ya estaba en la
  // página pagando nunca se le quita el descuento (decisión del usuario),
  // por eso la ruta de pago no vuelve a revisar el vencimiento.
  if (initialForm && initialForm.compare_at_amount != null) {
    const query = await searchParams
    const rawCid = query.cid ?? query.contact_id
    const cid = Array.isArray(rawCid) ? rawCid[0] : rawCid
    let expired = false
    if (cid) {
      try {
        const db = supabaseAdmin()
        const { data: formRow } = await db.from("payment_forms").select("account_id").eq("slug", slug).maybeSingle()
        expired = !!formRow?.account_id && (await isDiscountExpiredFor(db, formRow.account_id, { contactId: cid }))
      } catch (error) {
        console.error("[pay/[slug]] discount-expiry check failed:", error)
      }
    }
    if (expired) return <DiscountExpired />
  }

  return <CheckoutPage initialForm={initialForm} />
}

function DiscountExpired() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f5f5f7] p-6">
      <div className="w-full max-w-sm rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
        <p className="text-4xl" aria-hidden>⏳</p>
        <h1 className="mt-3 text-xl font-bold text-[#0d0d0d]">Este descuento ya no está disponible</h1>
      </div>
    </main>
  )
}
