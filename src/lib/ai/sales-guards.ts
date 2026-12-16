// ============================================================
// Sales-sequence guards for the AI auto-reply.
//
// 1. Text answer to pending buttons — a customer often types "Ok" / "Sí"
//    instead of tapping the "Sí" button the bot just sent. We treat that
//    as tapping the button (fires the same `interactive_reply`
//    automation) instead of letting the LLM improvise the next step.
// 2. Checkout only after the videos — the AI must never send the
//    purchase step (a text that fires an "Ir a Comprar" automation, or a
//    raw /pay/ link) while no video has been sent in the conversation.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { containsCheckoutLink } from '@/lib/automations/engine'

/** Lowercase, no accents/emoji/punctuation, single spaces. */
export function normalizeReply(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const YES = new Set([
  'ok', 'okay', 'okey', 'oki', 'okis', 'oka', 'k', 'si', 'sii', 'siii', 'sip', 'claro', 'dale', 'va', 'vale',
  'bueno', 'perfecto', 'de acuerdo', 'por supuesto', 'claro que si', 'si claro', 'si por favor', 'si porfa',
  'si porfavor', 'ok gracias', 'ok si', 'si ok', 'si quiero', 'si me interesa', 'me interesa', 'quiero',
  'lo quiero', 'si lo quiero', 'si deseo', 'si deseo verlo', 'si quiero verlo', 'quiero verlo', 'enviamelo',
  'envialo', 'mandamelo', 'mandalo', 'muestrame', 'a ver', 'si gracias', 'ok perfecto', 'perfecto gracias',
  'esta bien', 'ta bien', 'listo', 'si envialo', 'si mandalo', 'si porfavor envialo', 'ya', 'ok dale', 'si dale',
])
const NO = new Set([
  'no', 'no gracias', 'no me interesa', 'ahora no', 'por ahora no', 'no por ahora', 'no quiero', 'nop', 'no por el momento',
])
const THUMBS_UP = /^\s*(👍|👌|🙏|👍🏻|👍🏼|👍🏽|👍🏾|👍🏿)+\s*$/u

/** 'yes' | 'no' | null for a short free-text answer. */
export function classifyShortAnswer(text: string): 'yes' | 'no' | null {
  if (THUMBS_UP.test(text)) return 'yes'
  const n = normalizeReply(text)
  if (!n || n.split(' ').length > 6) return null
  if (YES.has(n)) return 'yes'
  if (NO.has(n)) return 'no'
  return null
}

interface Btn { id: string; title: string }

/** Pick the "Sí…" / "No…" button of a reply-button message. */
export function pickButton(buttons: Btn[], answer: 'yes' | 'no'): string | null {
  const isYes = (b: Btn) => /(^|_)si(_|$)/i.test(b.id) || /^(✅\s*)?s[ií]\b/i.test(b.title.trim())
  const isNo = (b: Btn) => /(^|_)no(_|$)/i.test(b.id) || /^(❌\s*)?no\b/i.test(b.title.trim())
  const hits = buttons.filter(answer === 'yes' ? (b) => isYes(b) && !isNo(b) : (b) => isNo(b) && !isYes(b))
  return hits.length === 1 ? hits[0].id : null
}

/**
 * If the customer's latest message is a short "sí/ok/no" typed right
 * after a reply-button message from us, return the id of the button it
 * means. Only when our latest message IS that button message (nothing
 * else was said in between) and it is recent (48 h).
 */
export async function resolveTypedButtonAnswer(
  db: SupabaseClient,
  conversationId: string,
): Promise<string | null> {
  const { data } = await db
    .from('messages')
    .select('sender_type, content_type, content_text, interactive_payload, created_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(8)
  const rows = (data ?? []) as {
    sender_type: string
    content_type: string
    content_text: string | null
    interactive_payload: { kind?: string; buttons?: Btn[] } | null
    created_at: string
  }[]
  if (rows.length < 2 || rows[0].sender_type !== 'customer' || rows[0].content_type !== 'text') return null
  const answer = classifyShortAnswer(rows[0].content_text ?? '')
  if (!answer) return null
  const ours = rows.find((r) => r.sender_type !== 'customer')
  // Only customer messages may sit between our button message and now.
  const idx = ours ? rows.indexOf(ours) : -1
  if (!ours || rows.slice(1, idx).some((r) => r.sender_type !== 'customer')) return null
  if (ours.content_type !== 'interactive' || ours.interactive_payload?.kind !== 'buttons') return null
  if (Date.now() - new Date(ours.created_at).getTime() > 48 * 3600 * 1000) return null
  return pickButton(ours.interactive_payload.buttons ?? [], answer)
}

type StepLike = { step_type: string; step_config: Record<string, unknown>; branches?: unknown }

function stepsSendCheckout(steps: StepLike[] | null | undefined): boolean {
  for (const s of steps ?? []) {
    if (s.step_type === 'send_cta_url' && containsCheckoutLink(String(s.step_config?.url ?? ''))) return true
    if (s.step_type === 'send_message' && containsCheckoutLink(String(s.step_config?.text ?? ''))) return true
    const br = s.branches as Record<string, StepLike[] | undefined> | null | undefined
    if (br && typeof br === 'object') for (const k of Object.keys(br)) if (Array.isArray(br[k]) && stepsSendCheckout(br[k])) return true
  }
  return false
}

/**
 * True when sending `text` would put a checkout link in front of the
 * customer: it contains a /pay/ link itself, or it matches a keyword of
 * an active outbound `keyword_match` automation that sends one.
 */
export async function replySendsCheckout(
  db: SupabaseClient,
  accountId: string,
  text: string,
): Promise<boolean> {
  if (containsCheckoutLink(text)) return true
  const { data } = await db
    .from('automations')
    .select('trigger_config, automation_steps(step_type, step_config)')
    .eq('account_id', accountId)
    .eq('is_active', true)
    .eq('trigger_type', 'keyword_match')
  const low = text.toLowerCase()
  for (const a of (data ?? []) as { trigger_config: { keywords?: string[]; direction?: string } | null; automation_steps?: StepLike[] }[]) {
    const cfg = a.trigger_config ?? {}
    if (cfg.direction === 'inbound') continue
    if (!(cfg.keywords ?? []).some((k) => k && low.includes(k.toLowerCase()))) continue
    if (stepsSendCheckout(a.automation_steps)) return true
  }
  return false
}

/** True once any video has been sent to the customer in this conversation. */
export async function videosAlreadySent(db: SupabaseClient, conversationId: string): Promise<boolean> {
  const { data } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .neq('sender_type', 'customer')
    .eq('content_type', 'video')
    .limit(1)
  return !!data && data.length > 0
}

/** Extra system rule used to regenerate a reply that jumped to checkout. */
export const VIDEOS_FIRST_RULE =
  'REGLA DEL SISTEMA (obligatoria, tiene prioridad sobre todo lo demás): este cliente TODAVÍA NO ha recibido los videos del libro. ' +
  'NO le envíes todavía el enlace ni el mensaje para comprar (nada de "Ir a Comprar"). ' +
  'Responde de forma breve y natural a lo que dijo y ofrécele el video usando tu frase habitual para ofrecer el video del libro.'
