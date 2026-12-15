"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePresence } from "@/hooks/use-presence";
import { formatLastSeenEs } from "@/lib/last-seen";
import { PresenceDot } from "@/components/presence/presence-dot";
import { presenceLabel } from "@/lib/presence";
import { cn } from "@/lib/utils";
import type {
  Conversation,
  Message,
  MessageReaction,
  Contact,
  ConversationStatus,
  MessageTemplate,
  Profile,
  Tag,
  InteractiveMessagePayload,
} from "@/types";
import {
  MessageSquare,
  ChevronDown,
  UserPlus,
  Check,
  Clock,
  ArrowLeft,
  RefreshCw,
  PanelRightOpen,
  PanelRightClose,
  Tag as TagIcon,
  AlertTriangle,
  GripVertical,
  Trash2,
  Loader2,
} from "lucide-react";
import { format, isToday, isYesterday, differenceInHours } from "date-fns";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  arrayMove,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { addContactTag, deleteContactTag } from "@/lib/contacts/tag-api";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MessageBubble } from "./message-bubble";
import { MessageActions } from "./message-actions";
import { MediaLightbox } from "./media-lightbox";
import { collectMediaGallery } from "@/lib/media/gallery";
import {
  MessageComposer,
  CHAT_MEDIA_BUCKET,
  type SendMediaPayload,
} from "./message-composer";
import { deleteAccountMedia } from "@/lib/storage/upload-media";
import { TemplatePicker } from "./template-picker";
import { AiThreadBanner } from "./ai-thread-banner";
import { AdReferralCard } from "./ad-referral-card";
import { PhoneCountryBadge } from "./phone-country-badge";
import { buildReplyPreview } from "./reply-quote";
import { renderTemplateBody } from "@/lib/whatsapp/template-body";
import { ChargeFromConversationDialog } from "@/components/payments/charge-from-conversation-dialog";
import { DiscountSendMenu } from "./discount-send-menu";
import { PostsaleSendMenu } from "./postsale-send-menu";
import { toast } from "sonner";

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

interface EditingDraft {
  id: string;
  originalText: string;
}

interface MessageThreadProps {
  conversation: Conversation | null;
  contact: Contact | null;
  messages: Message[];
  onMessagesLoaded: (messages: Message[]) => void;
  onNewMessage: (message: Message) => void;
  onUpdateMessage: (id: string, updates: Partial<Message>) => void;
  onStatusChange: (conversationId: string, status: ConversationStatus) => void;
  onAssignChange: (
    conversationId: string,
    assignedAgentId: string | null,
  ) => void;
  /**
   * On mobile, the thread is shown full-screen with the conversation list
   * hidden. This callback lets the page deselect the active conversation
   * and reveal the list again. Rendered as a back-arrow in the header on
   * mobile only.
   */
  onBack?: () => void;
  /**
   * Increment to force the messages + reactions fetch effects to refire.
   * Parent bumps this on realtime reconnect / tab visibility → visible
   * so the open thread catches up on any events sent while the WS was
   * disconnected or the tab was throttled. Optional so existing callers
   * keep working.
   */
  resyncToken?: number;
  /**
   * Fired by the manual-refresh button in the thread header. The parent
   * typically bumps the same `resyncToken` it controls — this gives the
   * user a way to force a refetch when they suspect realtime missed an
   * event (or they're impatient). Optional so existing callers keep
   * working; the button is only rendered when this is provided.
   */
  onRefresh?: () => void;
  /**
   * Desktop-only contact-panel toggle. The page owns the open/closed
   * state (it's the one that renders the sidebar), so the thread just
   * reflects it and asks the page to flip it. Both optional so existing
   * callers keep working; the toggle button only renders when
   * `onToggleContactPanel` is wired up.
   */
  contactPanelOpen?: boolean;
  onToggleContactPanel?: () => void;
  /**
   * Fired after a tag is added to or removed from the active contact via
   * the header's quick tag picker. The contact sidebar keeps its own copy
   * of the contact's tags (fetched independently), so the page uses this
   * to bump a refresh token and keep both views in sync. Optional so
   * existing callers keep working.
   */
  onTagsChange?: () => void;
  /**
   * Fired after the header's delete-contact action successfully removes
   * the active contact. The page owns the selected-conversation state,
   * so it's the one that clears the thread view (there's nothing left to
   * show — the conversation cascade-deleted along with the contact).
   * Optional so existing callers keep working; the delete button only
   * renders when this is provided.
   */
  onContactDeleted?: () => void;
}

function formatDateSeparator(dateStr: string, t: ReturnType<typeof useTranslations>): string {
  const date = new Date(dateStr);
  if (isToday(date)) return t("today");
  if (isYesterday(date)) return t("yesterday");
  return format(date, "MMMM d, yyyy");
}

function groupMessagesByDate(messages: Message[]) {
  const groups: { date: string; messages: Message[] }[] = [];
  let currentDate = "";

  for (const msg of messages) {
    const day = format(new Date(msg.created_at), "yyyy-MM-dd");
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: msg.created_at, messages: [msg] });
    } else {
      groups[groups.length - 1].messages.push(msg);
    }
  }

  return groups;
}

const STATUS_OPTIONS: { label: string; value: ConversationStatus; color: string }[] = [
  { label: "Open", value: "open", color: "text-primary" },
  { label: "Pending", value: "pending", color: "text-amber-400" },
  { label: "Closed", value: "closed", color: "text-muted-foreground" },
];

/**
 * WhatsApp-style doodle background applied to the chat area (both the
 * active thread and the empty state). The SVG tile lives at
 * `/public/inbox-doodle.svg`; the slate-950 colour sits underneath so
 * the doodles read as a subtle pattern rather than a stark grid.
 *
 * Defined once at module scope so the two render paths can't drift —
 * if we ever switch the asset, both spots update together.
 */
const DOODLE_BG_CLASSES =
  "bg-background bg-[url('/inbox-doodle.svg')] bg-repeat";

// Header tags panel: drag-to-reorder + resize preferences, device-scoped.
const TAGS_ORDER_STORAGE_KEY = "wacrm:inbox:tags-panel-order";
const TAGS_PANEL_SIZE_STORAGE_KEY = "wacrm:inbox:tags-panel-size";
const TAGS_PANEL_DEFAULT_SIZE = { width: 224, height: 256 };
const TAGS_PANEL_MIN_SIZE = { width: 180, height: 160 };
const TAGS_PANEL_MAX_SIZE = { width: 480, height: 640 };

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

export function MessageThread({
  conversation,
  contact,
  messages,
  onMessagesLoaded,
  onNewMessage,
  onUpdateMessage,
  onStatusChange,
  onAssignChange,
  onBack,
  resyncToken = 0,
  onRefresh,
  contactPanelOpen,
  onToggleContactPanel,
  onTagsChange,
  onContactDeleted,
}: MessageThreadProps) {
  const t = useTranslations("Inbox.messageThread");
  const tTimer = useTranslations("Inbox.sessionTimer");
  const tQuote = useTranslations("Inbox.replyQuote");

  const { user } = useAuth();
  const { getPresence, getRow, now } = usePresence();
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);
  // Purely visual spin state for the manual-refresh button. The actual
  // refetch is fire-and-forget through `onRefresh` (which bumps the
  // parent's resyncToken); the 700ms spin is just feedback so the click
  // doesn't feel like a no-op. Cleared via the timer ref on unmount.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);
  const handleRefreshClick = useCallback(() => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    onRefresh();
    refreshTimerRef.current = setTimeout(() => {
      setIsRefreshing(false);
      refreshTimerRef.current = null;
    }, 700);
  }, [isRefreshing, onRefresh]);
  const [replyTo, setReplyTo] = useState<ReplyDraft | null>(null);
  // Editing a sent message = drafting a correction (migration 044);
  // WhatsApp's Cloud API has no real edit/recall endpoint. Mutually
  // exclusive with replyTo — starting one clears the other.
  const [editingDraft, setEditingDraft] = useState<EditingDraft | null>(null);
  // Which attachment the media viewer is showing. Lives here rather than in
  // the bubble so the viewer can page through every image/video in the
  // thread (issue #373). Paired with the conversation it belongs to and read
  // back through that check below, so switching threads closes the viewer
  // without an effect racing the messages refetch.
  const [openMedia, setOpenMedia] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);

  // Profiles are bounded by RLS to rows the current user is allowed to
  // see — today that's just the current user, but the dropdown keeps the
  // shape ready for shared-team workspaces without a refactor.
  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("profiles")
      .select("*")
      .order("full_name")
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.error("Failed to fetch profiles:", error);
          return;
        }
        setProfiles((data as Profile[]) ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Tag picker state for the header's quick tag selector. `allTags` is
  // every tag defined for the account (for the dropdown list);
  // `contactTagIds` are the ones currently applied to the active
  // contact. Both refetch whenever the active contact changes — mirrors
  // the contact sidebar's own tag fetch, which is intentionally kept
  // separate (they're different components, synced via `onTagsChange`).
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [contactTagIds, setContactTagIds] = useState<string[]>([]);
  const contactId = contact?.id;
  useEffect(() => {
    if (!contactId) {
      setContactTagIds([]);
      return;
    }
    let cancelled = false;
    const supabase = createClient();
    (async () => {
      const [tagsRes, contactTagsRes] = await Promise.all([
        supabase.from("tags").select("*").order("name"),
        supabase.from("contact_tags").select("tag_id").eq("contact_id", contactId),
      ]);
      if (cancelled) return;
      if (tagsRes.data) setAllTags(tagsRes.data as Tag[]);
      if (contactTagsRes.data) {
        setContactTagIds(contactTagsRes.data.map((ct) => ct.tag_id as string));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [contactId]);

  const handleToggleContactTag = useCallback(
    async (tagId: string) => {
      if (!contactId) return;
      const isSelected = contactTagIds.includes(tagId);

      // Optimistic update — the picker should feel instant.
      setContactTagIds((prev) =>
        isSelected ? prev.filter((id) => id !== tagId) : [...prev, tagId]
      );

      try {
        if (isSelected) {
          await deleteContactTag(contactId, tagId);
        } else {
          await addContactTag(contactId, tagId);
        }
        onTagsChange?.();
      } catch (err) {
        // Roll back on failure.
        setContactTagIds((prev) =>
          isSelected ? [...prev, tagId] : prev.filter((id) => id !== tagId)
        );
        const reason = err instanceof Error ? err.message : "unknown error";
        toast.error(`Failed to update tags: ${reason}`);
      }
    },
    [contactId, contactTagIds, onTagsChange],
  );

  // Delete-contact confirmation, triggered from the header. Deleting the
  // contact row cascades (ON DELETE CASCADE, migration 001) to its
  // conversations/messages/tags, so a single delete is enough here — the
  // parent just needs to clear the now-nonexistent conversation out of
  // its view via `onContactDeleted`.
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [isDeletingContact, setIsDeletingContact] = useState(false);

  const handleDeleteContact = useCallback(async () => {
    if (!contactId) return;
    setIsDeletingContact(true);
    try {
      const supabase = createClient();
      const { error } = await supabase.from("contacts").delete().eq("id", contactId);
      if (error) throw error;
      toast.success(t("contactDeleted"));
      setDeleteConfirmOpen(false);
      onContactDeleted?.();
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown error";
      toast.error(`${t("contactDeleteFailed")}: ${reason}`);
    } finally {
      setIsDeletingContact(false);
    }
  }, [contactId, onContactDeleted, t]);

  // Drag-to-reorder + persistent resize for the header's tags panel.
  // Order and size are device-scoped display preferences (not shared
  // across users/tabs), so localStorage is enough — no DB round-trip.
  const [tagOrder, setTagOrder] = useState<string[]>([]);
  const [tagsPanelSize, setTagsPanelSize] = useState(TAGS_PANEL_DEFAULT_SIZE);

  useEffect(() => {
    try {
      const storedOrder = localStorage.getItem(TAGS_ORDER_STORAGE_KEY);
      if (storedOrder) {
        const parsed = JSON.parse(storedOrder);
        if (Array.isArray(parsed)) setTagOrder(parsed.filter((id) => typeof id === "string"));
      }
      const storedSize = localStorage.getItem(TAGS_PANEL_SIZE_STORAGE_KEY);
      if (storedSize) {
        const parsed = JSON.parse(storedSize);
        if (typeof parsed?.width === "number" && typeof parsed?.height === "number") {
          setTagsPanelSize({
            width: clamp(parsed.width, TAGS_PANEL_MIN_SIZE.width, TAGS_PANEL_MAX_SIZE.width),
            height: clamp(parsed.height, TAGS_PANEL_MIN_SIZE.height, TAGS_PANEL_MAX_SIZE.height),
          });
        }
      }
    } catch {
      // localStorage can throw in private-browsing / sandboxed contexts.
    }
  }, []);

  // `allTags` sorted by the user's saved drag order; tags that aren't in
  // the saved order yet (new tags, or first run) keep their fetched
  // (alphabetical) order and are appended after the ones the user placed.
  const orderedTags = useMemo(() => {
    if (tagOrder.length === 0) return allTags;
    const byId = new Map(allTags.map((tag) => [tag.id, tag]));
    const ordered: Tag[] = [];
    for (const id of tagOrder) {
      const tag = byId.get(id);
      if (tag) {
        ordered.push(tag);
        byId.delete(id);
      }
    }
    for (const tag of allTags) {
      if (byId.has(tag.id)) ordered.push(tag);
    }
    return ordered;
  }, [allTags, tagOrder]);

  const tagsDragSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleTagsDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      // Base off `orderedTags` (not the raw `tagOrder`) so tags that were
      // never dragged before — including ones just created, which only
      // exist implicitly appended at the end of `orderedTags` — are found
      // at their rendered index instead of being missing from the base
      // array entirely (which silently aborted the reorder).
      const base = orderedTags.map((tag) => tag.id);
      const oldIndex = base.indexOf(String(active.id));
      const newIndex = base.indexOf(String(over.id));
      if (oldIndex < 0 || newIndex < 0) return;
      const next = arrayMove(base, oldIndex, newIndex);
      try {
        localStorage.setItem(TAGS_ORDER_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Persistence is best-effort; ignore storage failures.
      }
      setTagOrder(next);
    },
    [orderedTags],
  );

  // Manual resize (dnd-kit only handles reordering, not resizing) — a
  // pointer-drag on an edge/corner handle tracks movement via document
  // listeners so it keeps working even if the cursor leaves the panel.
  const tagsResizeRef = useRef<{
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
    axis: "x" | "y" | "xy";
  } | null>(null);

  const handleTagsResizeStart = useCallback(
    (axis: "x" | "y" | "xy") => (e: React.PointerEvent) => {
      e.preventDefault();
      tagsResizeRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startWidth: tagsPanelSize.width,
        startHeight: tagsPanelSize.height,
        axis,
      };

      const handleMove = (ev: PointerEvent) => {
        const state = tagsResizeRef.current;
        if (!state) return;
        setTagsPanelSize((prev) => ({
          width:
            state.axis === "y"
              ? prev.width
              : clamp(
                  state.startWidth + (ev.clientX - state.startX),
                  TAGS_PANEL_MIN_SIZE.width,
                  TAGS_PANEL_MAX_SIZE.width,
                ),
          height:
            state.axis === "x"
              ? prev.height
              : clamp(
                  state.startHeight + (ev.clientY - state.startY),
                  TAGS_PANEL_MIN_SIZE.height,
                  TAGS_PANEL_MAX_SIZE.height,
                ),
        }));
      };

      const handleUp = () => {
        tagsResizeRef.current = null;
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        setTagsPanelSize((current) => {
          try {
            localStorage.setItem(TAGS_PANEL_SIZE_STORAGE_KEY, JSON.stringify(current));
          } catch {
            // Persistence is best-effort; ignore storage failures.
          }
          return current;
        });
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
    },
    [tagsPanelSize],
  );

  // Session timer: 24h, or 72h for ad-origin chats
  const sessionInfo = useMemo(() => {
    if (!messages.length) return { expired: false, remaining: "" };

    // Find last customer message
    const lastCustomerMsg = [...messages]
      .reverse()
      .find((m) => m.sender_type === "customer");

    if (!lastCustomerMsg) return { expired: true, remaining: "No customer messages" };

    // Chats that came from a Click-to-WhatsApp ad (click in the last 72h)
    // get a 72h window instead of 24h. Verified in prod on 2026-11-01: Meta
    // delivered a free-form message ~28h after the customer's last message
    // in an ad-origin chat. If Meta starts rejecting these with error
    // 131047, go back to a flat 24h.
    const adClickAt = conversation?.ad_referral_updated_at
      ? new Date(conversation.ad_referral_updated_at)
      : null;
    const fromAd =
      !!adClickAt && differenceInHours(new Date(), adClickAt) < 72;
    const windowHours = fromAd ? 72 : 24;

    const hoursSince = differenceInHours(new Date(), new Date(lastCustomerMsg.created_at));
    const expired = hoursSince >= windowHours;

    if (expired) {
      return { expired: true, remaining: tTimer("expired") };
    }

    const hoursLeft = windowHours - hoursSince;
    const remaining =
      hoursLeft >= 1
        ? tTimer("xhRemaining", { hours: Math.floor(hoursLeft) })
        : tTimer("xmRemaining", { minutes: Math.floor(hoursLeft * 60) });

    return { expired, remaining };
  }, [messages, tTimer, conversation?.ad_referral_updated_at]);

  // Store latest callback in a ref so fetchMessages doesn't need to
  // depend on `onMessagesLoaded` — otherwise parent re-renders cause
  // fetchMessages to change → useEffect re-fires → refetch → realtime
  // UPDATE on conversations.unread_count → parent re-renders → LOOP.
  // The ref is written inside an effect so the mutation doesn't happen
  // during render (React 19 refs rule); consumers only read `.current`
  // inside the async fetch completion, which runs after the render.
  const onMessagesLoadedRef = useRef(onMessagesLoaded);
  useEffect(() => {
    onMessagesLoadedRef.current = onMessagesLoaded;
  });

  const conversationId = conversation?.id;
  const hasUnread = (conversation?.unread_count ?? 0) > 0;

  const mediaMessageId =
    openMedia && openMedia.conversationId === conversationId
      ? openMedia.messageId
      : null;
  const handleMediaChange = useCallback(
    (messageId: string | null) => {
      setOpenMedia(
        messageId && conversationId ? { conversationId, messageId } : null,
      );
    },
    [conversationId],
  );

  // Fetch messages whenever the selected conversation changes. Kept
  // separate from the unread-reset effect so that incoming messages
  // arriving while the thread is open don't trigger a full refetch —
  // they only flip hasUnread, which only the reset effect listens to.
  useEffect(() => {
    if (!conversationId) return;

    const supabase = createClient();
    let cancelled = false;

    (async () => {
      setLoading(true);

      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: true });

      if (cancelled) return;

      if (error) {
        console.error("Failed to fetch messages:", error);
      } else {
        onMessagesLoadedRef.current(data ?? []);
      }

      if (!cancelled) setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus —
    // realtime is best-effort and any message events sent while the WS
    // was disconnected or throttled are otherwise lost.
  }, [conversationId, resyncToken]);

  // Reactions fetch — pulls the current state from the DB. Kept separate
  // from the channel subscription below so a `resyncToken` bump just
  // refetches the rows without also tearing down and rebuilding the
  // realtime channel.
  useEffect(() => {
    if (!conversationId) {
      setReactions([]);
      return;
    }
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("message_reactions")
        .select("*")
        .eq("conversation_id", conversationId);
      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch reactions:", error);
        return;
      }
      setReactions((data as MessageReaction[]) ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  // Reactions realtime subscription per conversation. Subscribing here
  // (not at the page level) keeps the channel scoped to the visible
  // conversation and avoids cross-conversation chatter on a busy inbox.
  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();

    const channel = supabase
      .channel(`reactions:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => {
            if (prev.some((r) => r.id === row.id)) return prev;
            // Swap any matching optimistic temp row for the real one so
            // the pill doesn't double up after a successful POST.
            const tempIdx = prev.findIndex(
              (r) =>
                r.id.startsWith("temp-") &&
                r.message_id === row.message_id &&
                r.actor_type === row.actor_type &&
                r.actor_id === row.actor_id,
            );
            if (tempIdx >= 0) {
              const copy = prev.slice();
              copy[tempIdx] = row;
              return copy;
            }
            return [...prev, row];
          });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => prev.map((r) => (r.id === row.id ? row : r)));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const old = payload.old as Partial<MessageReaction>;
          if (!old?.id) return;
          setReactions((prev) => prev.filter((r) => r.id !== old.id));
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId]);

  // Clear any in-progress reply/edit draft when the active conversation
  // changes — a quote (or a correction-in-progress) pulled from
  // conversation A shouldn't bleed into conversation B.
  useEffect(() => {
    setReplyTo(null);
    setEditingDraft(null);
  }, [conversationId]);

  // Reset the server-side unread_count to 0 whenever an unread count
  // surfaces on the active conversation — covers both (a) opening a
  // conversation that had unread messages and (b) new messages arriving
  // while the user is already viewing the thread (webhook server-bumps
  // unread_count to N+1; the realtime UPDATE propagates it into the
  // client, which re-runs this effect and flips it back to 0).
  //
  // Guarding on hasUnread prevents the eq-update loop: once unread_count
  // is 0 the condition is false, so no further UPDATE is issued.
  useEffect(() => {
    if (!conversationId || !hasUnread) return;
    const supabase = createClient();
    supabase
      .from("conversations")
      .update({ unread_count: 0 })
      .eq("id", conversationId)
      .then(({ error }) => {
        if (error) console.error("Failed to reset unread_count:", error);
      });
  }, [conversationId, hasUnread]);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    if (scrollRef.current) {
      const el = scrollRef.current;
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const handleSend = useCallback(
    async (text: string, replyToId?: string, editsId?: string): Promise<boolean> => {
      if (!conversation) return false;

      const tempId = `temp-${Date.now()}`;

      // Optimistic update — shows the message immediately with "sending" status
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "text",
        content_text: text,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
        edits_message_id: editsId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);
      setEditingDraft(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "text",
            content_text: text,
            reply_to_message_id: replyToId,
            edits_message_id: editsId,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send message:", reason);
          toast.error(`Failed to send: ${reason}`);
          // Mark the optimistic bubble as failed so the user sees what happened
          onUpdateMessage(tempId, { status: "failed" });
          return false;
        }

        // Success — the realtime INSERT event will replace the temp bubble
        // with the real DB row. If realtime hasn't arrived yet, at least
        // flip status to 'sent' so the UI stops showing "sending".
        onUpdateMessage(tempId, { status: "sent" });
        return true;
      } catch (err) {
        console.error("Failed to send message:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
        return false;
      }
    },
    [conversation, onNewMessage, onUpdateMessage]
  );

  const handleSendMedia = useCallback(
    async (payload: SendMediaPayload) => {
      if (!conversation) return;

      // Documents show their filename in our own bubble (and to the
      // recipient as the Meta caption when no caption was typed); other
      // kinds use the caption as-is. Audio carries no caption.
      const contentText =
        payload.kind === "document"
          ? payload.caption || payload.filename || "Document"
          : payload.caption;

      const tempId = `temp-${Date.now()}`;
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: payload.kind,
        content_text: contentText,
        media_url: payload.mediaUrl,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: payload.replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: payload.kind,
            media_url: payload.mediaUrl,
            content_text: contentText,
            filename: payload.filename,
            reply_to_message_id: payload.replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send media:", reason);
          toast.error(`Failed to send: ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          // The upload never reached the recipient — GC the orphaned
          // object rather than leaving it in the public bucket forever.
          void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send media:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
        void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
      }
    },
    [conversation, onNewMessage, onUpdateMessage],
  );

  const handleSendInteractive = useCallback(
    async (payload: InteractiveMessagePayload, replyToId?: string) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;
      // Optimistic bubble — renders the buttons/list immediately via the
      // interactive_payload, same as the persisted row will.
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "interactive",
        content_text: payload.body,
        interactive_payload: payload,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "interactive",
            interactive_payload: payload,
            reply_to_message_id: replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send interactive message:", reason);
          toast.error(`Failed to send: ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send interactive message:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage],
  );

  const handleStatusChange = useCallback(
    async (status: ConversationStatus) => {
      if (!conversation) return;

      const supabase = createClient();
      await supabase
        .from("conversations")
        .update({ status })
        .eq("id", conversation.id);

      onStatusChange(conversation.id, status);
    },
    [conversation, onStatusChange]
  );

  const handleOpenTemplates = useCallback(() => {
    setTemplateModalOpen(true);
  }, []);

  const handleSendTemplate = useCallback(
    async (
      template: MessageTemplate,
      values: {
        body: string[];
        headerText?: string;
        buttonParams?: Record<number, string>;
      },
    ) => {
      if (!conversation) return;

      const renderedBody = renderTemplateBody(template.body_text, values.body);
      const tempId = `temp-${Date.now()}`;

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "template",
        content_text: renderedBody,
        template_name: template.name,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "template",
            template_name: template.name,
            template_language: template.language,
            // Structured params drive the new send-builder path
            // (header media + URL button substitution). Body values
            // are mirrored under both shapes so the route can fall
            // back if the template row isn't found locally.
            template_message_params: {
              body: values.body,
              headerText: values.headerText,
              buttonParams: values.buttonParams,
            },
            template_params: values.body,
            content_text: renderedBody,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send template:", reason);
          toast.error(`Failed to send template: ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send template:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send template: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage],
  );

  // "Última actividad" for the header subtitle — the customer's most
  // recent INBOUND message, derived from the already-loaded (and
  // realtime-kept-fresh) thread rather than a separate query. This is
  // a CRM-derived timestamp, NOT WhatsApp's own presence/last-seen —
  // Meta never exposes that to a business. `null` when the contact
  // has never sent one (e.g. an outbound-only broadcast thread).
  const lastCustomerMessageAt = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender_type === "customer") return messages[i].created_at;
    }
    return null;
  }, [messages]);

  // Build a quick id → Message map so reply quotes can be rendered without
  // an extra fetch — the thread already holds the full conversation.
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // Reverse of edits_message_id: "does this message have a
  // correction?" — one map built per thread load rather than an
  // O(n²) scan per bubble. At most one correction is expected per
  // original in normal use, but if an agent corrects the same
  // message twice, the most recent correction wins (messages are in
  // chronological order).
  const correctionByOriginalId = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) {
      if (m.edits_message_id) map.set(m.edits_message_id, m);
    }
    return map;
  }, [messages]);

  // Images + videos in the thread, in order — the set the media viewer
  // pages through with ← / →.
  const mediaGallery = useMemo(() => collectMediaGallery(messages), [messages]);

  // Bucket reactions by their target message_id for O(1) per-bubble lookup.
  const reactionsByMessageId = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const bucket = map.get(r.message_id);
      if (bucket) bucket.push(r);
      else map.set(r.message_id, [r]);
    }
    return map;
  }, [reactions]);

  const contactDisplayName = contact?.name || contact?.phone || "Customer";

  // Author label for a quoted message: "You" when we sent the parent,
  // contact name when the customer sent it.
  const authorLabelFor = useCallback(
    (m: Message): string => {
      const isAgentMsg =
        m.sender_type === "agent" || m.sender_type === "bot";
      return isAgentMsg ? "You" : contactDisplayName;
    },
    [contactDisplayName],
  );

  const handleStartReply = useCallback(
    (msg: Message) => {
      setEditingDraft(null);
      setReplyTo({
        id: msg.id,
        authorLabel: authorLabelFor(msg),
        preview: buildReplyPreview(msg, tQuote),
      });
    },
    [authorLabelFor],
  );

  // Opens the composer in "correction" mode for one of our own text
  // messages. WhatsApp's Cloud API can't edit/recall what the customer
  // already received (migration 044) — this just pre-fills the input
  // so the agent can send a corrected message, linked to this one.
  const handleStartEdit = useCallback((msg: Message) => {
    setReplyTo(null);
    setEditingDraft({ id: msg.id, originalText: msg.content_text ?? "" });
  }, []);

  // "editado → ver corrección" badge target — scrolls the referenced
  // message into view within the thread's own scroll container rather
  // than the page, and briefly outlines it so the agent can spot it.
  const scrollToMessage = useCallback((messageId: string) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(
      `[data-message-id="${messageId}"]`,
    );
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.style.outline = "2px solid var(--primary)";
    el.style.borderRadius = "0.75rem";
    setTimeout(() => {
      el.style.outline = "";
    }, 1500);
  }, []);

  // Single reaction-set primitive. emoji === "" removes; otherwise adds/swaps.
  // The "toggle" semantic (pill click) is computed at the call site where the
  // current reactions for the bubble are already in scope — keeps this
  // function dependency-free w.r.t. the reaction list.
  const postReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!user?.id || !conversation) {
        console.warn("[reactions] missing user or conversation");
        return;
      }
      if (messageId.startsWith("temp-")) {
        toast.error("Wait for the message to finish sending");
        return;
      }

      const convId = conversation.id;
      const userId = user.id;
      let snapshot: MessageReaction[] = [];

      // Functional updater — captures the freshest reactions list, never a
      // stale closure. Snapshot stored for rollback on POST failure.
      setReactions((prev) => {
        snapshot = prev;
        const own = prev.find(
          (r) =>
            r.message_id === messageId &&
            r.actor_type === "agent" &&
            r.actor_id === userId,
        );
        if (emoji === "") return own ? prev.filter((r) => r !== own) : prev;
        if (own) return prev.map((r) => (r === own ? { ...own, emoji } : r));
        return [
          ...prev,
          {
            id: `temp-${Date.now()}`,
            message_id: messageId,
            conversation_id: convId,
            actor_type: "agent",
            actor_id: userId,
            emoji,
            created_at: new Date().toISOString(),
          },
        ];
      });

      try {
        const res = await fetch("/api/whatsapp/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, emoji }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Reaction failed: ${reason}`);
        setReactions(snapshot);
      }
    },
    [conversation, user?.id],
  );

  const handleAssignChange = useCallback(
    async (agentId: string | null) => {
      if (!conversation) return;

      const supabase = createClient();
      const { error } = await supabase
        .from("conversations")
        .update({ assigned_agent_id: agentId })
        .eq("id", conversation.id);

      if (error) {
        console.error("Failed to update assignment:", error);
        toast.error("Failed to update assignment");
        return;
      }

      onAssignChange(conversation.id, agentId);
    },
    [conversation, onAssignChange],
  );

  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  if (!conversation || !contact) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center", DOODLE_BG_CLASSES)}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <MessageSquare className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-muted-foreground">
          {t("selectConversation")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("selectConversationHint")}
        </p>
      </div>
    );
  }

  const displayName = contact.name || contact.phone;
  const messageGroups = groupMessagesByDate(messages);
  const currentStatus = STATUS_OPTIONS.find(
    (s) => s.value === conversation.status
  );
  const assignedAgentId = conversation.assigned_agent_id ?? null;
  const currentAssignee = profiles.find((p) => p.user_id === assignedAgentId);
  const assignLabel = assignedAgentId
    ? (currentAssignee?.full_name ?? t("assigned"))
    : t("assign");

  return (
    // `min-w-0` is load-bearing: the page already puts min-w-0 on the
    // thread's flex *wrapper* (issue #165), but this root keeps the
    // default `min-width: auto`, so a single wide message (long unbroken
    // URL/word) expands the whole thread past its flex share and the chat
    // paints on top of the contact sidebar at lg+ — outgoing bubbles get
    // clipped and the hover toolbar overlaps the Tags panel. Letting the
    // root shrink lets the bubbles' break-words / max-w caps apply.
    // Issue #257.
    <div className={cn("flex min-w-0 flex-1 flex-col", DOODLE_BG_CLASSES)}>
      {/* Header — solid card surface sits on top of the doodle so the
          name/avatar/dropdowns stay legible. */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-3 py-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {/* Back-to-list button — mobile only. Hidden on lg+ where the
              conversation list is always visible next to the thread. */}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("backToConversations")}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          {/* Celular: solo el círculo con la inicial. Al tocarlo abre un
              recuadro con nombre, teléfono y "Activo hace…" completos, así
              la franja de íconos tiene todo el espacio. En PC no cambia. */}
          <Popover>
            <PopoverTrigger
              aria-label="Ver información del contacto"
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground lg:hidden"
            >
              {displayName.charAt(0).toUpperCase()}
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto max-w-[85vw] gap-0.5 p-3 lg:hidden">
            <h2 className="break-all text-sm font-semibold text-foreground">{displayName}</h2>
            {contact.phone ? (
              <p className="break-all text-xs text-muted-foreground">{contact.phone}</p>
            ) : (
              // No phone on file (see ContactSidebar's matching banner for
              // why) — flagged here too since this header is visible even
              // when the sidebar is collapsed, and it's the first thing an
              // agent sees before trying to reply.
              <p className="flex items-center gap-1 text-xs text-amber-500">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                {t("noPhone")}
              </p>
            )}
            {/* Customer's own last-activity ("Activo hace…"), derived
                from their most recent inbound message — not
                WhatsApp's real presence, which Meta never exposes to
                a business. CRM-internal only: whether the agent/bot
                is typing right now is deliberately NOT shown here —
                the real signal for that is the WhatsApp
                typing_indicator sent to the customer's own phone (see
                the composer and the AI auto-reply pipeline), which
                this label has no bearing on either way. Hidden once
                the thread is closed, or if there's nothing to show. */}
            {conversation.status !== "closed" && lastCustomerMessageAt && (
              <p className="break-all text-[11px] text-muted-foreground/80">
                {formatLastSeenEs(lastCustomerMessageAt, now)}
              </p>
            )}
            </PopoverContent>
          </Popover>
          <div className="hidden lg:flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="hidden min-w-0 lg:block">
            <h2 className="truncate text-sm font-semibold text-foreground">{displayName}</h2>
            {contact.phone ? (
              <p className="truncate text-xs text-muted-foreground">{contact.phone}</p>
            ) : (
              // No phone on file (see ContactSidebar's matching banner for
              // why) — flagged here too since this header is visible even
              // when the sidebar is collapsed, and it's the first thing an
              // agent sees before trying to reply.
              <p className="flex items-center gap-1 truncate text-xs text-amber-500">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                {t("noPhone")}
              </p>
            )}
            {/* Customer's own last-activity ("Activo hace…"), derived
                from their most recent inbound message — not
                WhatsApp's real presence, which Meta never exposes to
                a business. CRM-internal only: whether the agent/bot
                is typing right now is deliberately NOT shown here —
                the real signal for that is the WhatsApp
                typing_indicator sent to the customer's own phone (see
                the composer and the AI auto-reply pipeline), which
                this label has no bearing on either way. Hidden once
                the thread is closed, or if there's nothing to show. */}
            {conversation.status !== "closed" && lastCustomerMessageAt && (
              <p className="truncate text-[11px] text-muted-foreground/80">
                {formatLastSeenEs(lastCustomerMessageAt, now)}
              </p>
            )}
          </div>
          {/* Session timer badge — hidden on the narrowest phones so
              the name + back arrow keep their room. */}
          <Badge
            variant="outline"
            className={cn(
              "ml-1 hidden gap-1 border-border text-[10px] sm:inline-flex sm:ml-2",
              sessionInfo.expired ? "text-red-400" : "text-primary"
            )}
          >
            <Clock className="h-3 w-3" />
            {sessionInfo.remaining}
          </Badge>
        </div>

        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          {/* Contact-panel toggle — desktop only. The contact sidebar
              eats a chunk of horizontal width that crowds the thread on
              smaller laptops; this lets agents reclaim it when they just
              want to read and reply. Hidden on mobile, where the sidebar
              never renders as a permanent panel anyway. Issue #258. */}
          {onToggleContactPanel && (
            <button
              type="button"
              onClick={onToggleContactPanel}
              aria-label={
                contactPanelOpen ? t("hideContactPanel") : t("showContactPanel")
              }
              title={contactPanelOpen ? t("hideContact") : t("showContact")}
              aria-pressed={contactPanelOpen}
              className={cn(
                "hidden h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:inline-flex",
                contactPanelOpen ? "text-primary" : "text-muted-foreground",
              )}
            >
              {contactPanelOpen ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Franja deslizable (celular): Actualizar, %, Tags y Cobrar, en ese
              orden. Si no caben, se desliza con el dedo y los íconos que
              salen se esconden por debajo (overflow), sin tapar el nombre
              ni los controles fijos de la derecha (estado, agente, borrar).
              En la PC todo cabe y se ve igual que antes. */}
          <div className="flex min-w-0 items-center gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {/* Manual refresh — forces a refetch of the messages + the
                conversation list (the parent bumps its resyncToken). Useful
                when realtime missed an event or the agent just wants to be
                sure nothing's stale. Only rendered when the parent wires
                up `onRefresh`. */}
            {onRefresh && (
              <button
                type="button"
                onClick={handleRefreshClick}
                disabled={isRefreshing}
                aria-label={t("refreshConversation")}
                title={t("refresh")}
                className={cn(
                  "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60",
                )}
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
                />
              </button>
            )}

            {/* Descuentos del país del contacto (sección Notas): abre la
                tarjeta elegida con botones "Enviar" a este chat. */}
            <DiscountSendMenu contactId={contactId} phone={contact.phone} onSendText={(text) => handleSend(text)} />

            {/* Ofertas de postventa (sección Postventa) del país del contacto. */}
            <PostsaleSendMenu phone={contact.phone} onSendText={(text) => handleSend(text)} />

            {/* Tags panel — quick add/remove without leaving the chat
                (issue: tagging previously required opening the contact
                record from Contacts). Mirrors the contact sidebar's tag
                list and the conversation list's tag-filter picker. Built on
                Popover rather than the Menu-based DropdownMenu because it
                needs free-form pointer interaction inside it (drag-to-reorder
                + resize handles) that a menu's item-selection semantics would
                fight with. */}
            <Popover>
              <PopoverTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  contactTagIds.length > 0 ? "text-primary" : "text-muted-foreground"
                )}
              >
                <TagIcon className="h-3 w-3" />
                <span className="hidden sm:inline">{t("tags")}</span>
                {contactTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {contactTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="relative flex w-auto flex-col gap-0 overflow-hidden border-border bg-popover p-0"
                style={{ width: tagsPanelSize.width, height: tagsPanelSize.height }}
              >
                {allTags.length === 0 ? (
                  <p className="p-3 text-sm text-muted-foreground">
                    {t("noTagsAvailable")}
                  </p>
                ) : (
                  <ScrollArea className="min-h-0 flex-1 p-1">
                    <DndContext
                      sensors={tagsDragSensors}
                      collisionDetection={closestCenter}
                      onDragEnd={handleTagsDragEnd}
                    >
                      <SortableContext
                        items={orderedTags.map((tag) => tag.id)}
                        strategy={verticalListSortingStrategy}
                      >
                        <div className="flex flex-col gap-0.5">
                          {orderedTags.map((tag) => (
                            <SortableTagRow
                              key={tag.id}
                              tag={tag}
                              checked={contactTagIds.includes(tag.id)}
                              onToggle={() => handleToggleContactTag(tag.id)}
                              dragLabel={t("dragToReorder")}
                            />
                          ))}
                        </div>
                      </SortableContext>
                    </DndContext>
                  </ScrollArea>
                )}
  
                {/* Resize handles — right edge (width), bottom edge (height),
                    and the corner (both at once). Sizes persist to
                    localStorage on pointerup so the panel reopens at
                    whatever size the user last left it. */}
                <div
                  onPointerDown={handleTagsResizeStart("x")}
                  className="absolute right-0 top-0 h-full w-1.5 cursor-ew-resize touch-none"
                  aria-label={t("resizeTagsPanelWidth")}
                  role="separator"
                />
                <div
                  onPointerDown={handleTagsResizeStart("y")}
                  className="absolute bottom-0 left-0 h-1.5 w-full cursor-ns-resize touch-none"
                  aria-label={t("resizeTagsPanelHeight")}
                  role="separator"
                />
                <div
                  onPointerDown={handleTagsResizeStart("xy")}
                  className="absolute bottom-0 right-0 h-3 w-3 cursor-nwse-resize touch-none"
                  aria-label={t("resizeTagsPanel")}
                  role="separator"
                />
              </PopoverContent>
            </Popover>

            {/* Payments module's Inbox entry point — generates a
                payment link prefilled with this contact and sends it
                right here, in the same conversation the agent is
                already in. Needs a resolved contact to attach the link
                to, same gate the tag picker below uses. */}
            {contactId && (
              <ChargeFromConversationDialog
                contactId={contactId}
                conversationId={conversation.id}
              />
            )}
          </div>

          {/* Status dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  currentStatus?.color ?? "text-muted-foreground"
                )}>
                {currentStatus ? t(`status${currentStatus.label}`) : t("status")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {STATUS_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => handleStatusChange(opt.value)}
                  className={cn("text-sm", opt.color)}
                >
                  {t(`status${opt.label}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Assign dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                assignedAgentId ? "text-primary" : "text-muted-foreground"
              )}
            >
              <UserPlus className="h-3 w-3" />
              {/* At-a-glance online/away/offline for the assigned agent,
                  without opening the dropdown — the per-row dots inside
                  it already cover every teammate. */}
              {assignedAgentId && (
                <PresenceDot
                  status={getPresence(assignedAgentId)}
                  label={presenceLabel(
                    getPresence(assignedAgentId),
                    getRow(assignedAgentId)?.last_seen_at ?? null,
                    now,
                  )}
                />
              )}
              <span className="hidden sm:inline">{assignLabel}</span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {profiles.length === 0 ? (
                <DropdownMenuItem disabled className="text-sm text-muted-foreground">
                  {t("noTeammates")}
                </DropdownMenuItem>
              ) : (
                profiles.map((p) => {
                  const isSelected = p.user_id === assignedAgentId;
                  const presence = getPresence(p.user_id);
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => handleAssignChange(p.user_id)}
                      className={cn(
                        "text-sm",
                        isSelected ? "text-primary" : "text-popover-foreground"
                      )}
                    >
                      <PresenceDot
                        status={presence}
                        label={presenceLabel(
                          presence,
                          getRow(p.user_id)?.last_seen_at ?? null,
                          now
                        )}
                        className="mr-2"
                      />
                      <span className="flex-1">
                        {p.full_name}
                        {p.user_id === user?.id ? t("me") : ""}
                      </span>
                      {isSelected && <Check className="ml-2 h-3 w-3" />}
                    </DropdownMenuItem>
                  );
                })
              )}
              {assignedAgentId && (
                <>
                  <DropdownMenuSeparator className="bg-border" />
                  <DropdownMenuItem
                    onClick={() => handleAssignChange(null)}
                    className="text-sm text-muted-foreground"
                  >
                    {t("unassign")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Delete contact — surfaces the action here so agents don't
              have to leave the thread and go to Contacts just to remove
              one. Gated behind a confirmation dialog since it's
              irreversible (cascade-deletes the conversation/messages
              too). Only rendered when the page wires up
              `onContactDeleted`. */}
          {onContactDeleted && (
            <button
              type="button"
              onClick={() => setDeleteConfirmOpen(true)}
              aria-label={t("deleteContact")}
              title={t("deleteContact")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Delete-contact confirmation */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="bg-popover border-border text-popover-foreground sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground">
              {t("deleteContactTitle")}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t("deleteContactDesc", { name: displayName })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteConfirmOpen(false)}
              disabled={isDeletingContact}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={handleDeleteContact}
              disabled={isDeletingContact}
            >
              {isDeletingContact && <Loader2 className="size-4 animate-spin" />}
              {t("deleteContactConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Messages Area */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Customer's country (from the phone's calling code) — floats over
          the messages area, in the top-left corner under the header by
          default (desktop and mobile). Draggable; keyed per
          conversation so reopening a chat resets it to that spot. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-start pl-0.5 pt-0.5">
        <PhoneCountryBadge
          key={conversation.id}
          phone={contact.phone}
          className="pointer-events-auto"
        />
      </div>
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <p className="text-sm text-muted-foreground">{t("noMessagesYet")}</p>
            <p className="text-xs text-muted-foreground">
              {t("sendTemplateHint")}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {messageGroups.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="mb-4 flex items-center justify-center">
                  <span className="rounded-full bg-muted px-3 py-1 text-[10px] font-medium text-muted-foreground">
                    {formatDateSeparator(group.date, t)}
                  </span>
                </div>
                {/* Messages */}
                <div className="space-y-2">
                  {group.messages.map((msg) => {
                    const parent = msg.reply_to_message_id
                      ? messagesById.get(msg.reply_to_message_id)
                      : null;
                    const reply = parent
                      ? {
                          authorLabel:
                            parent.sender_type === "agent" || parent.sender_type === "bot"
                              ? t("me") 
                              : contact?.name || contact?.phone || "Unknown",
                          preview: buildReplyPreview(parent, tQuote),
                        }
                      : null;
                    const msgReactions = reactionsByMessageId.get(msg.id);
                    // Toggle is computed at the call site — `msgReactions`
                    // and `user?.id` are already in scope, no extra hook.
                    const handlePillToggle = (emoji: string) => {
                      const own = msgReactions?.find(
                        (r) =>
                          r.actor_type === "agent" &&
                          r.actor_id === user?.id,
                      );
                      const next = own?.emoji === emoji ? "" : emoji;
                      void postReaction(msg.id, next);
                    };
                    // Edit ("send a correction") is only offered for our
                    // own plain-text sends — WhatsApp's Cloud API has no
                    // real edit/recall endpoint (migration 044), so this
                    // is scoped to the one case where "retype and resend"
                    // is unambiguous. Media/template/interactive stay
                    // out of v1.
                    const isOwnTextMessage =
                      (msg.sender_type === "agent" || msg.sender_type === "bot") &&
                      msg.content_type === "text" &&
                      !!msg.content_text;
                    const correction = correctionByOriginalId.get(msg.id);
                    return (
                      <div key={msg.id} data-message-id={msg.id}>
                        {/* Click-to-WhatsApp ad origin, when this exact
                            message carried Meta's `referral` (migration
                            042) — rendered inline, like the WhatsApp
                            Business mobile app. */}
                        {msg.referral && (
                          <AdReferralCard referral={msg.referral} />
                        )}
                        <MessageActions
                          message={msg}
                          onReply={() => handleStartReply(msg)}
                          onReact={(emoji) => {
                            if (emoji) void postReaction(msg.id, emoji);
                          }}
                          onEdit={isOwnTextMessage ? () => handleStartEdit(msg) : undefined}
                        >
                          <MessageBubble
                            message={msg}
                            reply={reply}
                            reactions={msgReactions}
                            currentUserId={user?.id}
                            onToggleReaction={handlePillToggle}
                            onOpenMedia={handleMediaChange}
                            correctionPreview={correction?.content_text}
                            onViewCorrection={
                              correction
                                ? () => scrollToMessage(correction.id)
                                : undefined
                            }
                          />
                        </MessageActions>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      </div>

      {/* AI auto-reply banner — take over an active bot, or resume it
          after a handoff. Renders nothing unless the account has
          auto-reply configured. */}
      <AiThreadBanner
        conversationId={conversation.id}
        disabled={conversation.ai_autoreply_disabled ?? false}
        handoffSummary={conversation.ai_handoff_summary}
        assignedAgentId={assignedAgentId}
        currentUserId={user?.id}
        aiAgentId={conversation.ai_agent_id}
        onChange={(patch) => {
          if ("assigned_agent_id" in patch) {
            onAssignChange(conversation.id, patch.assigned_agent_id ?? null);
          }
        }}
      />

      {/* Composer */}
      <MessageComposer
        conversationId={conversation.id}
        sessionExpired={sessionInfo.expired}
        onSend={handleSend}
        onSendMedia={handleSendMedia}
        onSendInteractive={handleSendInteractive}
        onOpenTemplates={handleOpenTemplates}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        editing={editingDraft}
        onClearEditing={() => setEditingDraft(null)}
      />

      <TemplatePicker
        open={templateModalOpen}
        onOpenChange={setTemplateModalOpen}
        onSelect={handleSendTemplate}
      />

      {/* Full-size viewer for the thread's images/videos. Renders nothing
          until a bubble opens it. */}
      <MediaLightbox
        items={mediaGallery}
        activeId={mediaMessageId}
        onActiveIdChange={handleMediaChange}
        contactLabel={contactDisplayName}
      />
    </div>
  );
}

/**
 * One row in the header's tags panel. The grip icon carries dnd-kit's
 * drag listeners; the rest of the row is a plain toggle button, so
 * clicking the tag name never gets mistaken for a drag start.
 */
function SortableTagRow({
  tag,
  checked,
  onToggle,
  dragLabel,
}: {
  tag: Tag;
  checked: boolean;
  onToggle: () => void;
  dragLabel: string;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: tag.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} className="flex items-center gap-1">
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="cursor-grab touch-none px-0.5 text-muted-foreground hover:text-foreground active:cursor-grabbing"
        aria-label={dragLabel}
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onToggle}
        className="flex flex-1 items-center gap-2 rounded-md py-1 pr-2 text-sm text-popover-foreground hover:bg-accent hover:text-accent-foreground"
      >
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: tag.color }}
        />
        <span className="flex-1 truncate text-left">{tag.name}</span>
        {checked && <Check className="h-3.5 w-3.5 shrink-0" />}
      </button>
    </div>
  );
}
