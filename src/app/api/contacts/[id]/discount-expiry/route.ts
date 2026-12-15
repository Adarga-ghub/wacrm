import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/payments/admin-db'
import {
  DISCOUNT_EXPIRY_DEFAULT_MINUTES,
  DISCOUNT_EXPIRY_MAX_MINUTES,
  ensureDiscountExpiryField,
  getContactDiscountExpiry,
} from '@/lib/payments/discount-expiry'

// /api/contacts/[id]/discount-expiry — cuenta regresiva del descuento
// de un contacto (botón % del encabezado del chat).
//   GET    → { expires_at: string | null }
//   POST   { minutes } → fija el vencimiento a ahora + minutos
//   DELETE → quita el vencimiento ("Mantener oferta")

async function loadContact(ctx: Awaited<ReturnType<typeof requireRole>>, contactId: string) {
  const { data } = await ctx.supabase
    .from('contacts')
    .select('id')
    .eq('id', contactId)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  return data
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireRole('agent')
    const { id } = await params
    if (!(await loadContact(ctx, id))) return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    const at = await getContactDiscountExpiry(ctx.supabase, ctx.accountId, id)
    return NextResponse.json({ expires_at: at?.toISOString() ?? null })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireRole('agent')
    const { id } = await params
    if (!(await loadContact(ctx, id))) return NextResponse.json({ error: 'Contact not found' }, { status: 404 })

    const body = (await request.json().catch(() => null)) as { minutes?: unknown } | null
    const raw = body?.minutes ?? DISCOUNT_EXPIRY_DEFAULT_MINUTES
    const minutes = Math.round(Number(raw))
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > DISCOUNT_EXPIRY_MAX_MINUTES) {
      return NextResponse.json({ error: 'Minutos no válidos' }, { status: 400 })
    }

    const fieldId = await ensureDiscountExpiryField(
      // Crear el campo requiere rol admin (RLS); se crea con la clave de
      // servidor, siempre dentro de la cuenta del agente ya verificada.
      supabaseAdmin(),
      ctx.accountId,
      ctx.userId,
    )
    const expiresAt = new Date(Date.now() + minutes * 60_000).toISOString()
    const { error } = await ctx.supabase
      .from('contact_custom_values')
      .upsert({ contact_id: id, custom_field_id: fieldId, value: expiresAt }, { onConflict: 'contact_id,custom_field_id' })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ expires_at: expiresAt })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireRole('agent')
    const { id } = await params
    if (!(await loadContact(ctx, id))) return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    const { data: field } = await ctx.supabase
      .from('custom_fields')
      .select('id')
      .eq('account_id', ctx.accountId)
      .eq('field_name', 'Descuento vence')
    const ids = ((field as { id: string }[] | null) ?? []).map((f) => f.id)
    if (ids.length) {
      const { error } = await ctx.supabase
        .from('contact_custom_values')
        .delete()
        .eq('contact_id', id)
        .in('custom_field_id', ids)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ expires_at: null })
  } catch (error) {
    return toErrorResponse(error)
  }
}
