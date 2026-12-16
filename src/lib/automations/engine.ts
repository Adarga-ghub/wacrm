import type {
  Automation,
  AutomationLogStepResult,
  AutomationStep,
  AutomationTriggerType,
  ConditionStepConfig,
  KeywordMatchTriggerConfig,
  InteractiveReplyTriggerConfig,
  TagTriggerConfig,
  SendMessageStepConfig,
  SendButtonsStepConfig,
  SendListStepConfig,
  SendCtaUrlStepConfig,
  SendTemplateStepConfig,
  SendAudioStepConfig,
  SendVideoStepConfig,
  SendImageStepConfig,
  SendDocumentsStepConfig,
  SendWebhookStepConfig,
  TagStepConfig,
  UpdateContactFieldStepConfig,
  WaitStepConfig,
  CreateDealStepConfig,
  AssignConversationStepConfig,
  SendConversionEventStepConfig,
} from '@/types'
import { supabaseAdmin } from './admin-client'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { MAX_TAG_CHAIN_DEPTH, getTagChainDepth } from '@/lib/contacts/tag-chain'
import { MAX_OUTBOUND_CHAIN_DEPTH, getOutboundChainDepth } from './dispatch-chain'
import {
  engineSendText,
  engineSendTemplate,
  engineSendInteractive,
  engineSendAudio,
  engineSendVideo,
  engineSendImage,
  engineSendDocument,
} from './meta-send'
import { sendMetaConversionEvent } from './meta-conversion'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { ctaHeaderImageUrl, validateCtaUrlConfig } from '@/lib/whatsapp/cta-url'
import { engineSendCtaUrl } from '@/lib/flows/meta-send'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { MAX_INLINE_WAIT_SECONDS } from './validate'

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export interface AutomationContext {
  /** Raw message text, for keyword_match + message_content conditions. */
  message_text?: string
  /** Conversation the event belongs to, if any. */
  conversation_id?: string
  /** Arbitrary variables accumulated during execution. */
  vars?: Record<string, unknown>
  /** The tag id that was added, for tag_added trigger. */
  tag_id?: string
  /** Agent the conversation was assigned to, for conversation_assigned. */
  agent_id?: string
  /** Button / list-row id the customer tapped, for interactive_reply. */
  interactive_reply_id?: string
  /** Which side sent `message_text` — drives `keyword_match`'s
   *  `direction` filter. Absent is treated as `'inbound'` (every
   *  dispatch site that fires for a customer message predates this
   *  field and never set it). */
  message_direction?: 'inbound' | 'outbound'
}

export interface DispatchInput {
  /** Account-level tenancy key. Drives the lookup of which active
   *  automations to fire — `automations.account_id` is the tenant
   *  isolation after migration 017. Replaces the previous `userId`
   *  field; the per-automation user_id is read off each row when
   *  needed (sender identity for outbound messages, log audit). */
  accountId: string
  triggerType: AutomationTriggerType
  contactId?: string | null
  context?: AutomationContext
  /**
   * Scope dispatch to exactly this one automation instead of every
   * active automation matching `triggerType` for the account. Every
   * other trigger type deliberately fires ALL matching automations
   * (e.g. every `keyword_match` automation whose keyword matches
   * should run) — `payment_received` is the exception: a payment
   * form/price is linked to at most one automation
   * (`payment_forms.automation_id`), and firing every
   * `payment_received` automation account-wide on every sale would
   * mean a payment for one product delivers every product's files.
   * Still re-checks `account_id`/`trigger_type`/`is_active` against
   * this id rather than trusting the caller.
   */
  automationId?: string
}

/**
 * Fire active automations matching the given trigger for an account
 * — every one of them, unless `automationId` narrows it to exactly
 * one (see that field's doc).
 *
 * Must never throw — callers use fire-and-forget from the webhook.
 * All errors are caught and logged; per-automation failures are
 * recorded into automation_logs with status='failed'.
 */
export async function runAutomationsForTrigger(input: DispatchInput): Promise<void> {
  try {
    const db = supabaseAdmin()

    // Tenant isolation. `contactId` can be caller-supplied (the manual
    // POST /api/automations/engine entrypoint reads it straight from the
    // request body), and every step below runs through the service-role
    // client, which bypasses RLS. So before any step can touch the
    // contact, verify it actually belongs to this account. A foreign or
    // forged id is refused silently — callers are fire-and-forget, and a
    // distinct error would leak whether a given contact UUID exists.
    if (input.contactId) {
      const { data: owned, error: ownErr } = await db
        .from('contacts')
        .select('id')
        .eq('id', input.contactId)
        .eq('account_id', input.accountId)
        .maybeSingle()
      if (ownErr) {
        console.error('[automations] contact ownership check failed:', ownErr)
        return
      }
      if (!owned) {
        console.warn('[automations] contact not in account, refusing dispatch', input.contactId)
        return
      }
    }

    let automationsQuery = db
      .from('automations')
      .select('*')
      .eq('account_id', input.accountId)
      .eq('trigger_type', input.triggerType)
      .eq('is_active', true)
    if (input.automationId) automationsQuery = automationsQuery.eq('id', input.automationId)
    const { data: automations, error } = await automationsQuery

    if (error) {
      console.error('[automations] fetch failed:', error)
      return
    }
    if (!automations || automations.length === 0) return

    for (const automation of automations as Automation[]) {
      if (!triggerMatches(automation, input.context)) continue
      try {
        await executeAutomation(automation, input)
      } catch (err) {
        console.error('[automations] execute failed:', automation.id, err)
      }
    }
  } catch (err) {
    console.error('[automations] dispatch failed:', err)
  }
}

/**
 * Fire `keyword_match` (direction: outbound) automations for a message
 * the CRM just sent the customer — regardless of whether a human agent
 * typed it, a Flow/Automation step sent it, or the AI agent auto-
 * replied. Every one of those call sites is a fresh chain root
 * (`chainDepth` omitted / 0) EXCEPT an automation's own `send_message`/
 * `send_template`/`send_buttons`/`send_list` step, which passes the
 * current chain depth (`getOutboundChainDepth(args.context)`) — that's
 * the only path where firing this can recursively trigger another
 * outbound automation whose own send step fires this again, so it's
 * the only one that needs the cap.
 *
 * Must never throw — every caller sends a message as its primary job;
 * a broken keyword automation must not fail the send.
 */
/** True when the text/URL points at one of our checkout pages (`/pay/<slug>`). */
export function containsCheckoutLink(text: string | null | undefined): boolean {
  return !!text && /https?:\/\/\S+\/pay\/[a-z0-9][a-z0-9-]*/i.test(text)
}

export async function dispatchOutboundMessage(input: {
  accountId: string
  contactId: string | null | undefined
  conversationId?: string
  text: string
  chainDepth?: number
}): Promise<void> {
  try {
    if (!input.contactId || !input.text.trim()) return
    const depth = input.chainDepth ?? 0
    if (depth >= MAX_OUTBOUND_CHAIN_DEPTH) {
      console.warn(
        '[automations] outbound keyword_match chain depth limit reached',
        { accountId: input.accountId, contactId: input.contactId, depth },
      )
      return
    }
    await runAutomationsForTrigger({
      accountId: input.accountId,
      triggerType: 'keyword_match',
      contactId: input.contactId,
      context: {
        message_text: input.text,
        message_direction: 'outbound',
        conversation_id: input.conversationId,
        vars: { _outbound_chain_depth: depth + 1 },
      },
    })
    if (containsCheckoutLink(input.text)) {
      await runAutomationsForTrigger({
        accountId: input.accountId,
        triggerType: 'checkout_link_sent',
        contactId: input.contactId,
        context: { conversation_id: input.conversationId, vars: { _outbound_chain_depth: depth + 1 } },
      })
    }
  } catch (err) {
    console.error('[automations] dispatchOutboundMessage failed:', err)
  }
}

/**
 * Resume a run that was parked at a wait step. Called from the cron
 * endpoint after it grabs a due `automation_pending_executions` row.
 */
export async function resumePendingExecution(pending: {
  id: string
  automation_id: string
  /** Audit-only; the automation row carries account_id for tenancy. */
  user_id: string
  /** Account-scoped lookups read from the automation row, so this
   *  field is just here to mirror the row shape and keep the cron's
   *  pass-through self-documenting. */
  account_id: string
  contact_id: string | null
  log_id: string | null
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  next_step_position: number
  context: AutomationContext
}): Promise<void> {
  const db = supabaseAdmin()
  const { data: automation, error } = await db
    .from('automations')
    .select('*')
    .eq('id', pending.automation_id)
    .single()

  if (error || !automation) {
    console.error('[automations] resume: missing automation', pending.automation_id, error)
    await markPending(pending.id, 'failed')
    return
  }

  // Guard: a `tag_added` automation's whole premise is "this tag is on
  // the contact." A `wait` step only records a delay + resume point
  // (see the 'wait' branch in executeStepsFrom) — it does NOT re-check
  // anything about the contact when the cron resumes it later. Without
  // this guard, a wait+reminder chain keyed on a tag (e.g. tag
  // "esperando respuesta" → wait 45m → remove tag + send reminder)
  // fires the reminder even after the customer already replied and the
  // tag was removed in the meantime, because nothing ever re-validates
  // that the tag is still there before continuing. Skip (not fail) the
  // resume when the triggering tag is gone — the automation's premise
  // no longer holds, so there is nothing left to do.
  if (pending.contact_id && automation.trigger_type === 'tag_added') {
    const tagId = (automation.trigger_config as TagTriggerConfig | null)?.tag_id
    if (tagId) {
      const { data: stillTagged } = await db
        .from('contact_tags')
        .select('tag_id')
        .eq('contact_id', pending.contact_id)
        .eq('tag_id', tagId)
        .maybeSingle()
      if (!stillTagged) {
        await appendResults(
          pending.log_id,
          [
            {
              step_id: 'wait-guard',
              step_type: 'wait',
              status: 'success',
              detail: `resume skipped: tag ${tagId} was removed before the wait elapsed`,
            },
          ],
          pending.parent_step_id === null ? 'success' : null,
          null,
        )
        await markPending(pending.id, 'done')
        return
      }
    }
  }

  try {
    await executeStepsFrom({
      automation: automation as Automation,
      contactId: pending.contact_id,
      context: pending.context ?? {},
      parentStepId: pending.parent_step_id,
      branch: pending.branch,
      startPosition: pending.next_step_position,
      logId: pending.log_id,
      triggerEvent: 'resumed_wait',
    })
    await markPending(pending.id, 'done')
  } catch (err) {
    console.error('[automations] resume failed:', err)
    await markPending(pending.id, 'failed')
  }
}

// ------------------------------------------------------------
// Internal execution
// ------------------------------------------------------------

async function executeAutomation(automation: Automation, input: DispatchInput) {
  const db = supabaseAdmin()

  const { data: log, error: logErr } = await db
    .from('automation_logs')
    .insert({
      automation_id: automation.id,
      // Tenancy: matches automation.account_id (NOT NULL post-017).
      account_id: automation.account_id,
      // Audit: keeps the historical "author of this automation"
      // pointer so logs still attribute to the right user even
      // after teammates join the account.
      user_id: automation.user_id,
      contact_id: input.contactId ?? null,
      trigger_event: input.triggerType,
      steps_executed: [],
      // Seeded pessimistically. The row is written BEFORE any step runs,
      // and every terminal path below overwrites it (`appendResults` at
      // the outermost scope, or `finalizeLog`). Seeding 'success' meant a
      // run that died mid-flight — the process frozen, the pod recycled —
      // left a permanent `status: 'success'` with `steps_executed: []`,
      // indistinguishable from an automation that genuinely had nothing
      // to do. 'failed' inverts that: the status only becomes success if
      // execution actually reached the end. See issue #409.
      status: 'failed',
    })
    .select()
    .single()

  if (logErr || !log) {
    console.error('[automations] cannot create log:', logErr)
    return
  }

  await executeStepsFrom({
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
    parentStepId: null,
    branch: null,
    startPosition: 0,
    logId: log.id,
    triggerEvent: input.triggerType,
  })

  // Atomic counter update via the SQL function from migration 007.
  // Doing this with a client-side read-modify-write raced when the
  // same automation fired for two contacts simultaneously — both
  // would read N and both write N+1, losing one count permanently.
  const { error: rpcErr } = await db.rpc('increment_automation_execution_count', {
    p_automation_id: automation.id,
  })
  if (rpcErr) {
    console.error('[automations] increment counter failed:', rpcErr)
  }
}

interface ExecuteArgs {
  automation: Automation
  contactId: string | null
  context: AutomationContext
  parentStepId: string | null
  branch: 'yes' | 'no' | null
  startPosition: number
  logId: string | null
  triggerEvent: string
}

async function executeStepsFrom(args: ExecuteArgs): Promise<void> {
  const db = supabaseAdmin()

  const baseQuery = db
    .from('automation_steps')
    .select('*')
    .eq('automation_id', args.automation.id)
    .gte('position', args.startPosition)
    .order('position', { ascending: true })

  const scoped =
    args.parentStepId === null
      ? baseQuery.is('parent_step_id', null)
      : baseQuery.eq('parent_step_id', args.parentStepId).eq('branch', args.branch ?? 'yes')

  const { data: steps, error: stepsErr } = await scoped

  if (stepsErr) {
    await finalizeLog(args.logId, 'failed', stepsErr.message)
    return
  }
  if (!steps || steps.length === 0) {
    if (args.parentStepId === null && args.logId) {
      await finalizeLog(args.logId, 'success', null)
    }
    return
  }

  const results: AutomationLogStepResult[] = []
  let status: 'success' | 'partial' | 'failed' = 'success'
  let errorMessage: string | null = null

  for (const step of steps as AutomationStep[]) {
    // `wait` with unit `seconds` is a short, in-process pause: sleep
    // right here and fall through to the next step in this same loop
    // iteration. It never touches `automation_pending_executions` or the
    // cron — the whole point is to smooth out message bursts on a live
    // run without parking the run or relying on the 5-minute cron tick.
    if (step.step_type === 'wait' && (step.step_config as WaitStepConfig).unit === 'seconds') {
      const cfg = step.step_config as WaitStepConfig
      const ms = waitInlineMs(cfg)
      await sleep(ms)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `waited ${cfg.amount}s`,
      })
      continue
    }

    // `wait` (minutes/hours/days) is the suspension point: enqueue and
    // stop processing this scope. The cron endpoint will pick it up later.
    if (step.step_type === 'wait') {
      const cfg = step.step_config as WaitStepConfig
      const ms = waitMs(cfg)
      await db.from('automation_pending_executions').insert({
        automation_id: args.automation.id,
        // Tenancy: account_id required NOT NULL post-017.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        contact_id: args.contactId,
        log_id: args.logId,
        parent_step_id: args.parentStepId,
        branch: args.branch,
        next_step_position: step.position + 1,
        context: args.context,
        run_at: new Date(Date.now() + ms).toISOString(),
        status: 'pending',
      })
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `waiting ${cfg.amount} ${cfg.unit}`,
      })
      status = 'partial'
      await appendResults(args.logId, results, status, errorMessage)
      return
    }

    try {
      if (step.step_type === 'condition') {
        const cfg = step.step_config as ConditionStepConfig
        const taken = await evaluateCondition(cfg, args)
        results.push({
          step_id: step.id,
          step_type: 'condition',
          status: 'success',
          detail: `branch=${taken ? 'yes' : 'no'}`,
        })
        // Recurse into the chosen branch at position 0 (children use their
        // own ordering within the branch scope).
        await executeStepsFrom({
          ...args,
          parentStepId: step.id,
          branch: taken ? 'yes' : 'no',
          startPosition: 0,
          logId: args.logId,
        })
        continue
      }

      const detail = await runStep(step, args)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'failed',
        detail: msg,
      })
      status = 'failed'
      errorMessage = msg
      break
    }
  }

  if (args.parentStepId === null) {
    await appendResults(args.logId, results, status, errorMessage)
  } else {
    // Nested branch — just append results; parent scope decides final status.
    await appendResults(args.logId, results, null, errorMessage)
  }
}

async function runStep(step: AutomationStep, args: ExecuteArgs): Promise<string> {
  const db = supabaseAdmin()

  switch (step.step_type) {
    case 'send_message': {
      const cfg = step.step_config as SendMessageStepConfig
      if (!args.contactId) throw new Error('send_message needs a contact')
      const text = interpolate(cfg.text, args)
      if (!text.trim()) throw new Error('send_message has empty text')
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendText({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        text,
      })
      await dispatchOutboundMessage({
        accountId: args.automation.account_id,
        contactId: args.contactId,
        conversationId,
        text,
        chainDepth: getOutboundChainDepth(args.context),
      })
      return `sent via Meta (${whatsapp_message_id})`
    }

    case 'send_buttons':
    case 'send_list': {
      const payload = step.step_config as SendButtonsStepConfig | SendListStepConfig
      if (!args.contactId) throw new Error(`${step.step_type} needs a contact`)
      // Validate against Meta's limits before the network call so a bad
      // payload surfaces as a clear failed-step detail rather than a raw
      // Meta 400 mid-conversation.
      const check = validateInteractivePayload(payload)
      if (!check.ok) throw new Error(check.error)
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendInteractive({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        payload,
      })
      await dispatchOutboundMessage({
        accountId: args.automation.account_id,
        contactId: args.contactId,
        conversationId,
        text: payload.body,
        chainDepth: getOutboundChainDepth(args.context),
      })
      return `interactive sent via Meta (${whatsapp_message_id})`
    }

    case 'send_cta_url': {
      const cfg = step.step_config as SendCtaUrlStepConfig
      if (!args.contactId) throw new Error('send_cta_url needs a contact')
      const check = validateCtaUrlConfig(cfg)
      if (!check.ok) throw new Error(check.error)
      const bodyText = interpolate(cfg.body, args)
      if (!bodyText.trim()) throw new Error('send_cta_url has empty text')
      const url = interpolateUrl(cfg.url, args).trim()
      const headerImageUrl = ctaHeaderImageUrl(cfg)
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendCtaUrl({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        bodyText,
        buttonText: cfg.button_text,
        url,
        headerImageUrl,
        headerText: headerImageUrl ? undefined : cfg.header_text || undefined,
        footerText: cfg.footer || undefined,
      })
      await dispatchOutboundMessage({
        accountId: args.automation.account_id,
        contactId: args.contactId,
        conversationId,
        text: bodyText,
        chainDepth: getOutboundChainDepth(args.context),
      })
      // The button opens a checkout page → "Checkout Link Sent" automations.
      if (containsCheckoutLink(url)) {
        await runAutomationsForTrigger({
          accountId: args.automation.account_id,
          triggerType: 'checkout_link_sent',
          contactId: args.contactId,
          context: { conversation_id: conversationId, vars: { _outbound_chain_depth: getOutboundChainDepth(args.context) + 1 } },
        })
      }
      return `link button sent via Meta (${whatsapp_message_id})`
    }

    case 'send_template': {
      const cfg = step.step_config as SendTemplateStepConfig
      if (!args.contactId) throw new Error('send_template needs a contact')
      if (!cfg.template_name) throw new Error('send_template needs template_name')
      const conversationId = await resolveConversationId(args)
      // Meta templates use positional {{1}}, {{2}}, … placeholders, so
      // we MUST emit params in strict numeric order. Lexicographic sort
      // of "1", "2", …, "10" yields "1", "10", "2", … which silently
      // scrambles every template with ≥10 variables.
      const params = cfg.variables
        ? Object.keys(cfg.variables)
            .sort((a, b) => {
              const na = Number(a)
              const nb = Number(b)
              const aNum = Number.isFinite(na)
              const bNum = Number.isFinite(nb)
              if (aNum && bNum) return na - nb
              if (aNum) return -1
              if (bNum) return 1
              return a.localeCompare(b)
            })
            .map((k) => String(cfg.variables![k]))
        : []
      const { whatsapp_message_id, content_text } = await engineSendTemplate({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        templateName: cfg.template_name,
        language: cfg.language,
        params,
      })
      await dispatchOutboundMessage({
        accountId: args.automation.account_id,
        contactId: args.contactId,
        conversationId,
        text: content_text,
        chainDepth: getOutboundChainDepth(args.context),
      })
      return `template sent via Meta (${whatsapp_message_id})`
    }

    case 'send_audio': {
      const cfg = step.step_config as SendAudioStepConfig
      if (!args.contactId) throw new Error('send_audio needs a contact')
      if (!cfg.media_url) throw new Error('send_audio needs an uploaded audio file')
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendAudio({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        mediaUrl: cfg.media_url,
      })
      return `audio sent via Meta (${whatsapp_message_id})`
    }

    case 'send_video': {
      const cfg = step.step_config as SendVideoStepConfig
      if (!args.contactId) throw new Error('send_video needs a contact')
      if (!cfg.media_url) throw new Error('send_video needs an uploaded video file')
      const conversationId = await resolveConversationId(args)
      // The caption is NOT re-dispatched as an outbound message (same as
      // audio): an outbound keyword_match on its text could otherwise
      // re-trigger the automation that sent this video.
      const { whatsapp_message_id } = await engineSendVideo({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        mediaUrl: cfg.media_url,
        caption: cfg.caption ? interpolate(cfg.caption, args) : undefined,
      })
      return `video sent via Meta (${whatsapp_message_id})`
    }

    case 'send_image': {
      const cfg = step.step_config as SendImageStepConfig
      if (!args.contactId) throw new Error('send_image needs a contact')
      if (!cfg.media_url) throw new Error('send_image needs an uploaded image file')
      const conversationId = await resolveConversationId(args)
      // Caption not re-dispatched as outbound, same as send_video.
      const { whatsapp_message_id } = await engineSendImage({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        mediaUrl: cfg.media_url,
        caption: cfg.caption ? interpolate(cfg.caption, args) : undefined,
      })
      return `image sent via Meta (${whatsapp_message_id})`
    }

    case 'send_documents': {
      const cfg = step.step_config as SendDocumentsStepConfig
      if (!args.contactId) throw new Error('send_documents needs a contact')
      const docs = cfg.documents ?? []
      if (docs.length === 0) throw new Error('send_documents needs at least one document')
      const conversationId = await resolveConversationId(args)
      // Strict one-by-one queue: `docs` is exactly the builder's final
      // visual order (reordering already happened client-side before
      // save). Each document is a separate Meta API call, and — per
      // Meta's own guidance against firing multiple heavy media sends
      // concurrently — the loop awaits the PREVIOUS send's success
      // before starting the next one; nothing here fires in parallel.
      // A failure partway through stops the queue immediately (no
      // skip-ahead, no reordering around it), and the thrown message
      // names which document it stopped on and how many landed before
      // it, so a failed automation_logs row is enough to diagnose
      // without a debugger.
      const sentIds: string[] = []
      for (const [i, doc] of docs.entries()) {
        if (!doc.media_url) {
          throw new Error(
            `send_documents: stopped at document ${i + 1} of ${docs.length} — missing its uploaded file (${sentIds.length} sent successfully before this)`,
          )
        }
        if (!doc.title?.trim()) {
          throw new Error(
            `send_documents: stopped at document ${i + 1} of ${docs.length} — missing a title (${sentIds.length} sent successfully before this)`,
          )
        }
        try {
          // Awaited — the next iteration does not start until Meta has
          // confirmed this send (a message id) or thrown.
          const { whatsapp_message_id } = await engineSendDocument({
            accountId: args.automation.account_id,
            userId: args.automation.user_id,
            conversationId,
            contactId: args.contactId,
            mediaUrl: doc.media_url,
            title: doc.title,
          })
          sentIds.push(whatsapp_message_id)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          throw new Error(
            `send_documents: stopped at document ${i + 1} of ${docs.length} ("${doc.title}") — ${msg} (${sentIds.length} sent successfully before this)`,
          )
        }
      }
      return `sent ${sentIds.length} document(s) via Meta, in order (${sentIds.join(', ')})`
    }

    case 'add_tag': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('add_tag needs contact + tag_id')
      const added = await addContactTagIfAbsent(db, {
        accountId: args.automation.account_id,
        contactId: args.contactId,
        tagId: cfg.tag_id,
      })
      if (!added) return `tag ${cfg.tag_id} already present`

      const depth = getTagChainDepth(args.context)
      if (depth >= MAX_TAG_CHAIN_DEPTH) {
        console.warn('[automations] tag_added chain depth limit reached', {
          automationId: args.automation.id,
          contactId: args.contactId,
          tagId: cfg.tag_id,
          depth,
        })
        return `tag ${cfg.tag_id} added; tag_added dispatch skipped at depth ${depth}`
      }

      await runAutomationsForTrigger({
        accountId: args.automation.account_id,
        triggerType: 'tag_added',
        contactId: args.contactId,
        context: {
          ...args.context,
          tag_id: cfg.tag_id,
          vars: {
            ...(args.context.vars ?? {}),
            _tag_chain_depth: depth + 1,
          },
        },
      })
      return `tag ${cfg.tag_id} added and tag_added dispatched`
    }

    case 'remove_tag': {
      // See add_tag: tenant scoping relies on the runAutomationsForTrigger
      // ownership guard, since contact_tags carries no account_id.
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('remove_tag needs contact + tag_id')
      await db
        .from('contact_tags')
        .delete()
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.tag_id)
      return `tag ${cfg.tag_id} removed`
    }

    case 'assign_conversation': {
      const cfg = step.step_config as AssignConversationStepConfig
      if (!args.contactId) throw new Error('assign_conversation needs a contact')
      let agentId = cfg.agent_id
      if (cfg.mode === 'round_robin') {
        // Pick any member of the account. The existing implementation
        // only ever returned the automation's author; preserving that
        // shape until a real round-robin algorithm replaces it.
        const { data: profiles } = await db
          .from('profiles')
          .select('user_id')
          .eq('account_id', args.automation.account_id)
          .limit(1)
        agentId = profiles?.[0]?.user_id
      }
      if (!agentId) return 'no agent resolved'
      await db
        .from('conversations')
        .update({ assigned_agent_id: agentId })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      return `assigned to ${agentId}`
    }

    case 'update_contact_field': {
      const cfg = step.step_config as UpdateContactFieldStepConfig
      if (!args.contactId) throw new Error('update_contact_field needs a contact')
      // Resolve workflow variables ({{ vars.* }}, {{ message.text }}) so custom
      // values can be populated dynamically from the triggering context.
      const value = interpolate(cfg.value, args)

      // Custom fields are encoded as `custom:<custom_field_id>`; anything else
      // is a built-in contact column.
      if (cfg.field.startsWith('custom:')) {
        const customFieldId = cfg.field.slice('custom:'.length)
        if (!customFieldId) {
          return `field ${cfg.field} not writable from automations`
        }
        // Defense in depth: the service-role client bypasses RLS, so confirm
        // the field definition belongs to this account before writing.
        const { data: field } = await db
          .from('custom_fields')
          .select('id')
          .eq('id', customFieldId)
          .eq('account_id', args.automation.account_id)
          .maybeSingle()
        if (!field) {
          return `field ${cfg.field} not writable from automations`
        }
        // Upsert on the table's UNIQUE(contact_id, custom_field_id) so repeated
        // runs overwrite rather than duplicate. Tenancy is enforced above and,
        // for the contact side, by the entry-point ownership guard.
        await db
          .from('contact_custom_values')
          .upsert(
            { contact_id: args.contactId, custom_field_id: customFieldId, value },
            { onConflict: 'contact_id,custom_field_id' },
          )
        return `custom field updated`
      }

      const allowed = new Set(['name', 'email', 'company'])
      if (!allowed.has(cfg.field)) {
        return `field ${cfg.field} not writable from automations`
      }
      // Defense in depth: scope the service-role write to the account so
      // a future caller that skips the entry-point ownership guard still
      // cannot write across tenants.
      await db
        .from('contacts')
        .update({ [cfg.field]: value, updated_at: new Date().toISOString() })
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
      return `${cfg.field} updated`
    }

    case 'create_deal': {
      const cfg = step.step_config as CreateDealStepConfig
      if (!cfg.pipeline_id || !cfg.stage_id) throw new Error('create_deal needs pipeline + stage')
      // Match the account's configured default currency rather than
      // the static `deals.currency` DB default — keeps automation-
      // created deals consistent with the one-currency-per-account
      // rule (issue #218). Fall back to USD if the row is somehow
      // missing the value (pre-021 forks).
      const { data: acct } = await db
        .from('accounts')
        .select('default_currency')
        .eq('id', args.automation.account_id)
        .maybeSingle()
      await db.from('deals').insert({
        // Tenancy + audit, same split as automation_logs above.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        pipeline_id: cfg.pipeline_id,
        stage_id: cfg.stage_id,
        contact_id: args.contactId,
        title: interpolate(cfg.title, args),
        value: cfg.value ?? 0,
        currency: acct?.default_currency ?? 'USD',
        status: 'open',
      })
      return 'deal created'
    }

    case 'send_webhook': {
      const cfg = step.step_config as SendWebhookStepConfig
      if (!cfg.url) throw new Error('send_webhook needs url')
      // SSRF guard: the URL and headers are account-controlled and the
      // server makes the request, so refuse any destination that resolves
      // to a private / loopback / link-local / reserved address. Mirrors
      // the webhook_endpoints delivery path (see lib/webhooks/deliver.ts).
      if (!(await isDeliverableUrl(cfg.url))) {
        throw new Error('send_webhook: destination not allowed')
      }
      const body = cfg.body_template ? interpolate(cfg.body_template, args) : JSON.stringify(args.context)
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.headers ?? {}) },
        body,
        // Do NOT follow redirects — a public URL could 3xx-bounce to an
        // internal address, defeating the guard above. Bound the request
        // so a hung/slow internal host can't tie up the runner.
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`webhook returned ${res.status}`)
      return `webhook ${res.status}`
    }

    case 'send_conversion_event': {
      const cfg = step.step_config as SendConversionEventStepConfig
      if (!args.contactId) throw new Error('send_conversion_event needs a contact')
      if (!cfg.event_name) throw new Error('send_conversion_event needs event_name')
      const result = await sendMetaConversionEvent({
        accountId: args.automation.account_id,
        contactId: args.contactId,
        eventName: cfg.event_name,
        value: cfg.value,
        currency: cfg.currency,
      })
      return result.reason
    }

    case 'close_conversation': {
      if (!args.contactId) throw new Error('close_conversation needs a contact')
      await db
        .from('conversations')
        .update({ status: 'closed', updated_at: new Date().toISOString() })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      return 'conversation closed'
    }

    case 'pause_ai': {
      // Turn the AI auto-reply OFF on this contact's chat (same flag as the
      // AI toggle in the inbox, so an agent can turn it back on by hand).
      if (!args.contactId) throw new Error('pause_ai needs a contact')
      await db
        .from('conversations')
        .update({ ai_autoreply_disabled: true })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      return 'AI auto-reply paused on this chat'
    }

    default:
      return `unknown step: ${step.step_type}`
  }
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

/**
 * Pick the conversation a send-type step should use. Prefer the id the
 * webhook handed us (it's the one that just got the inbound message);
 * fall back to the contact's conversation for resumed/wait paths and
 * manual engine POSTs. Throws if none exists — send steps have
 * no meaningful target without a conversation.
 */
async function resolveConversationId(args: ExecuteArgs): Promise<string> {
  const fromCtx = args.context.conversation_id
  if (fromCtx) return fromCtx
  if (!args.contactId) throw new Error('cannot resolve conversation: no contact')
  const { data, error } = await supabaseAdmin()
    .from('conversations')
    .select('id')
    .eq('account_id', args.automation.account_id)
    .eq('contact_id', args.contactId)
    .maybeSingle()
  if (error) throw new Error(`conversation lookup failed: ${error.message}`)
  if (!data?.id) {
    const prefix = args.triggerEvent === 'tag_added'
      ? 'tag_added automation cannot send'
      : 'cannot send'
    throw new Error(`${prefix}: contact has no existing conversation`)
  }
  return data.id as string
}

/** Letter, digit or underscore in any script — the "inside a word" test. */
const WORD_CHAR = '[\\p{L}\\p{N}_]'

/**
 * Whole-word keyword test, behind `match_type: 'word'` (issue #409 — a
 * one-letter keyword under `contains` fires on every message containing
 * that letter, e.g. "k" on "thanks").
 *
 * Deliberately NOT `\b`, which is defined against `[A-Za-z0-9_]` and so
 * breaks two cases that matter for WhatsApp traffic:
 *
 *   - A keyword carrying punctuation: `/\bhi!\b/` demands a word character
 *     after the "!", so it never matches "say hi!".
 *   - Any non-Latin script: every character of "안녕" is a non-word
 *     character to `\b`, so `/\b안녕\b/` matches nothing at all.
 *
 * Unicode-aware lookarounds handle both. Note this really is word-based:
 * it won't find "안녕" inside "안녕하세요", because a language that doesn't
 * delimit words with spaces has no word edge there. That's what `contains`
 * is for, and it stays the default.
 *
 * Exported for direct unit testing of the escaping / boundary edges.
 */
export function matchesWholeWord(
  text: string,
  keyword: string,
  caseSensitive = false,
): boolean {
  if (!keyword) return false
  // The keyword is account-supplied free text, so metacharacters have to
  // be literal — otherwise "(" is an unterminated group and RegExp throws.
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(
    `(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`,
    caseSensitive ? 'u' : 'iu',
  )
  return pattern.test(text)
}

export function triggerMatches(automation: Automation, ctx: AutomationContext | undefined): boolean {
  if (automation.trigger_type === 'keyword_match') {
    const cfg = automation.trigger_config as KeywordMatchTriggerConfig
    if (!cfg?.keywords || cfg.keywords.length === 0) return false
    if ((cfg.direction ?? 'inbound') !== (ctx?.message_direction ?? 'inbound')) {
      return false
    }
    const text = (ctx?.message_text ?? '').toString()
    if (!text) return false
    if (cfg.match_type === 'word') {
      return cfg.keywords.some((raw) =>
        matchesWholeWord(text, raw, cfg.case_sensitive),
      )
    }
    const haystack = cfg.case_sensitive ? text : text.toLowerCase()
    return cfg.keywords.some((raw) => {
      const k = cfg.case_sensitive ? raw : raw.toLowerCase()
      return cfg.match_type === 'exact' ? haystack === k : haystack.includes(k)
    })
  }

  // Match on the tapped button / list-row id (exact). Lets multi-step
  // menus be chained: automation A sends buttons, automation B fires on
  // the reply id and sends the next step.
  if (automation.trigger_type === 'interactive_reply') {
    const cfg = automation.trigger_config as InteractiveReplyTriggerConfig
    const replyId = ctx?.interactive_reply_id
    if (!replyId || !Array.isArray(cfg?.reply_ids) || cfg.reply_ids.length === 0) {
      return false
    }
    return cfg.reply_ids.includes(replyId)
  }

  if (automation.trigger_type === 'tag_added') {
    const cfg = automation.trigger_config as TagTriggerConfig
    const tagId = ctx?.tag_id
    return Boolean(tagId && cfg?.tag_id && cfg.tag_id === tagId)
  }

  return true
}

async function evaluateCondition(cfg: ConditionStepConfig, args: ExecuteArgs): Promise<boolean> {
  const db = supabaseAdmin()
  switch (cfg.subject) {
    case 'tag_presence': {
      if (!args.contactId || !cfg.operand) return false
      // contact_tags has no account_id column (its RLS keys off the parent
      // contact), so tenant scoping here relies on the contact-ownership
      // guard in runAutomationsForTrigger.
      const { count } = await db
        .from('contact_tags')
        .select('id', { count: 'exact', head: true })
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.operand)
      return (count ?? 0) > 0
    }
    case 'contact_field': {
      if (!args.contactId || !cfg.operand) return false
      // Scope to the account so the condition can't be turned into a
      // cross-tenant read oracle via the service-role client.
      const { data } = await db
        .from('contacts')
        .select(cfg.operand)
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      const v = (data as Record<string, unknown> | null)?.[cfg.operand]
      return v != null && String(v) === String(cfg.value ?? '')
    }
    case 'message_content': {
      const text = (args.context.message_text ?? '').toString()
      return text.toLowerCase().includes((cfg.value ?? '').toLowerCase())
    }
    case 'time_of_day': {
      // operand form "HH:mm-HH:mm" — true if now is within that window
      // (supports over-midnight ranges like "18:00-09:00").
      const [from, to] = (cfg.operand ?? '').split('-')
      if (!from || !to) return false
      const now = new Date()
      const mins = now.getHours() * 60 + now.getMinutes()
      const parse = (s: string) => {
        const [h, m] = s.split(':').map(Number)
        return (h || 0) * 60 + (m || 0)
      }
      const f = parse(from)
      const t = parse(to)
      return f <= t ? mins >= f && mins < t : mins >= f || mins < t
    }
    default:
      return false
  }
}

function waitMs(cfg: WaitStepConfig): number {
  const unitMs = cfg.unit === 'days' ? 86_400_000 : cfg.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, cfg.amount * unitMs)
}

/**
 * Delay for a `seconds`-unit wait step, run inline by `executeStepsFrom`.
 * Clamped to `MAX_INLINE_WAIT_SECONDS` as defense-in-depth — activation
 * validation (`validateStepsForActivation`) already rejects configs above
 * that cap, but this also covers automations saved before that cap
 * existed, or written directly through the API bypassing validation.
 */
function waitInlineMs(cfg: WaitStepConfig): number {
  const seconds = Math.min(Math.max(cfg.amount, 0), MAX_INLINE_WAIT_SECONDS)
  return seconds * 1_000
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function interpolate(s: string, args: ExecuteArgs): string {
  return s.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const [ns, prop] = String(key).split('.')
    if (ns === 'message' && prop === 'text') return String(args.context.message_text ?? '')
    if (ns === 'vars' && prop) return String(args.context.vars?.[prop] ?? '')
    return ''
  })
}

/** Like `interpolate`, but URL-encodes each value so it can sit in a
 *  query string (e.g. `?name={{ vars.name }}`) without breaking the link.
 *  `{{contact.*}}` is left in place — `engineSendCtaUrl` resolves it
 *  against the contact row it already loads. */
function interpolateUrl(s: string, args: ExecuteArgs): string {
  return s.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) =>
    key.startsWith('contact.') ? match : encodeURIComponent(interpolate(match, args)),
  )
}

async function appendResults(
  logId: string | null,
  newItems: AutomationLogStepResult[],
  status: 'success' | 'partial' | 'failed' | null,
  errorMessage: string | null,
) {
  if (!logId) return
  const db = supabaseAdmin()
  const { data: existing } = await db
    .from('automation_logs')
    .select('steps_executed, status')
    .eq('id', logId)
    .single()
  const merged = [
    ...((existing?.steps_executed as AutomationLogStepResult[] | undefined) ?? []),
    ...newItems,
  ]
  const update: Record<string, unknown> = { steps_executed: merged }
  // Only overwrite status on the outermost scope — nested branches pass null.
  if (status !== null) {
    update.status = status
  }
  if (errorMessage) update.error_message = errorMessage
  await db.from('automation_logs').update(update).eq('id', logId)
}

async function finalizeLog(
  logId: string | null,
  status: 'success' | 'partial' | 'failed',
  errorMessage: string | null,
) {
  if (!logId) return
  await supabaseAdmin()
    .from('automation_logs')
    .update({ status, error_message: errorMessage })
    .eq('id', logId)
}

async function markPending(id: string, status: 'done' | 'failed') {
  await supabaseAdmin()
    .from('automation_pending_executions')
    .update({ status })
    .eq('id', id)
}
