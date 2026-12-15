import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'

// ============================================================
// Vencimiento del descuento por contacto (botón % del Inbox →
// "Desactivar oferta").
//
// El agente fija, para un contacto, la hora en que se le vence el
// descuento (10 min por defecto). Pasada esa hora, ese contacto ya no
// puede abrir ni pagar ningún enlace de DESCUENTO (formularios con
// precio regular tachado, `design.compare_at_amount`); los enlaces de
// precio regular no se tocan.
//
// Se guarda en un campo personalizado del contacto ("Descuento vence",
// fecha ISO) para no necesitar una columna nueva en la base de datos.
// El campo se crea solo la primera vez que se usa.
// ============================================================

export const DISCOUNT_EXPIRY_FIELD_NAME = 'Descuento vence'
export const DISCOUNT_EXPIRY_DEFAULT_MINUTES = 10
export const DISCOUNT_EXPIRY_MAX_MINUTES = 7 * 24 * 60

/** Un formulario es "de descuento" si muestra un precio regular tachado. */
export function isDiscountForm(form: { design?: unknown }): boolean {
  const raw = (form.design as { compare_at_amount?: unknown } | null)?.compare_at_amount
  return raw != null && raw !== '' && Number(raw) > 0
}

/** Texto que se envía al cliente al activar la cuenta regresiva. */
export function discountExpiryMessage(minutes: number): string {
  const label = minutes === 1 ? '1 minuto' : `${minutes} minutos`
  return `⏳ Tu descuento especial se desactivará en ${label}. Si deseas aprovecharlo, hazlo ahora.`
}

async function findFieldId(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data } = await db
    .from('custom_fields')
    .select('id')
    .eq('account_id', accountId)
    .eq('field_name', DISCOUNT_EXPIRY_FIELD_NAME)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  return (data as { id: string } | null)?.id ?? null
}

/** Busca el campo "Descuento vence" de la cuenta y lo crea si no existe. */
export async function ensureDiscountExpiryField(
  db: SupabaseClient,
  accountId: string,
  userId: string,
): Promise<string> {
  const existing = await findFieldId(db, accountId)
  if (existing) return existing
  const { data, error } = await db
    .from('custom_fields')
    .insert({ account_id: accountId, user_id: userId, field_name: DISCOUNT_EXPIRY_FIELD_NAME, field_type: 'text' })
    .select('id')
    .single()
  if (error || !data) throw new Error(`No se pudo crear el campo "${DISCOUNT_EXPIRY_FIELD_NAME}": ${error?.message}`)
  return (data as { id: string }).id
}

function parseExpiry(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Hora de vencimiento guardada para un contacto (o null si no tiene). */
export async function getContactDiscountExpiry(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<Date | null> {
  const fieldId = await findFieldId(db, accountId)
  if (!fieldId) return null
  const { data } = await db
    .from('contact_custom_values')
    .select('value')
    .eq('contact_id', contactId)
    .eq('custom_field_id', fieldId)
    .maybeSingle()
  return parseExpiry((data as { value: unknown } | null)?.value)
}

/**
 * ¿Se le venció el descuento a este comprador? Se busca por id de
 * contacto (`?cid=` del enlace) y/o por su número de WhatsApp. Nunca
 * lanza: ante un error de lectura deja pasar (no bloquea una venta).
 */
export async function isDiscountExpiredFor(
  db: SupabaseClient,
  accountId: string,
  who: { contactId?: string | null; phone?: string | null },
  now: Date = new Date(),
): Promise<boolean> {
  try {
    const fieldId = await findFieldId(db, accountId)
    if (!fieldId) return false

    const contactIds = new Set<string>()
    if (who.contactId) {
      const { data } = await db
        .from('contacts')
        .select('id')
        .eq('id', who.contactId)
        .eq('account_id', accountId)
        .maybeSingle()
      if (data) contactIds.add((data as { id: string }).id)
    }
    const phone = normalizePhone(who.phone ?? '')
    if (phone.length >= 7) {
      // Últimos 8 dígitos: tolera el "+", espacios y el 0/1 de prefijo.
      const tail = phone.slice(-8)
      const { data } = await db
        .from('contacts')
        .select('id, phone')
        .eq('account_id', accountId)
        .like('phone', `%${tail}`)
        .limit(20)
      for (const c of (data as { id: string; phone: string | null }[] | null) ?? []) {
        if (normalizePhone(c.phone ?? '').endsWith(tail)) contactIds.add(c.id)
      }
    }
    if (contactIds.size === 0) return false

    const { data: values } = await db
      .from('contact_custom_values')
      .select('value')
      .eq('custom_field_id', fieldId)
      .in('contact_id', [...contactIds])
    return ((values as { value: unknown }[] | null) ?? []).some((v) => {
      const at = parseExpiry(v.value)
      return at != null && at.getTime() <= now.getTime()
    })
  } catch (err) {
    console.error('[discount-expiry] check failed:', err)
    return false
  }
}
