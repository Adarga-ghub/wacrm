"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import { cn } from "@/lib/utils";
import { countryNameFromIso, getPhoneCountry } from "@/lib/whatsapp/phone-country";
import type { Conversation, ConversationStatus, Tag } from "@/types";
import { Search, ChevronDown, X, Calendar, Globe, Star } from "lucide-react";
import { toast } from "sonner";
import { addContactTag, deleteContactTag } from "@/lib/contacts/tag-api";
import { formatDistanceToNow, isSameDay, isToday, isYesterday, startOfDay, subDays } from "date-fns";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";

// Whether the filtered-contacts count badge is shown next to the
// filter row. Device-scoped display preference, like the tags-panel
// order/size prefs — no DB round-trip needed.
const SHOW_FILTERED_COUNT_STORAGE_KEY = "wacrm:inbox:show-filtered-count";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};



type InboxFilter = ConversationStatus | "all" | "unread";

/**
 * Destacados: a contact is "starred" when it carries this tag. Using a tag
 * (instead of a new column) keeps it shared across devices/agents and lets
 * the existing tag filter show only the starred contacts.
 */
const STARRED_TAG_NAME = "DESTACADO";
/** Five-point star used as the avatar shape of a starred contact. */
const STAR_CLIP =
  "polygon(50% 0%, 61.5% 34.5%, 98% 35%, 68.5% 57%, 79.5% 92%, 50% 71%, 20.5% 92%, 31.5% 57%, 2% 35%, 38.5% 34.5%)";
const LETTER_OUTLINE = "-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 0 2px #000";

/** When a contact "entered" the inbox — filtered against `conversation.created_at`. */
type DateRangeFilter = "all" | "today" | "yesterday" | "dayBeforeYesterday" | "threeDaysAgo" | "last3days" | "last7days";

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  
  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => [
    { label: t("filterAll"), value: "all" },
    { label: t("filterUnread"), value: "unread" },
    { label: t("filterOpen"), value: "open" },
    { label: t("filterPending"), value: "pending" },
    { label: t("filterClosed"), value: "closed" },
  ], [t]);

  const DATE_RANGE_OPTIONS: { label: string; value: DateRangeFilter }[] = useMemo(() => [
    { label: t("dateAll"), value: "all" },
    { label: t("dateToday"), value: "today" },
    { label: t("dateYesterday"), value: "yesterday" },
    { label: t("dateDayBeforeYesterday"), value: "dayBeforeYesterday" },
    { label: t("dateThreeDaysAgo"), value: "threeDaysAgo" },
    { label: t("dateLast3Days"), value: "last3days" },
    { label: t("dateLast7Days"), value: "last7days" },
  ], [t]);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [dateRange, setDateRange] = useState<DateRangeFilter>("all");
  const [loading, setLoading] = useState(true);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);
  // Country filter — derived from the contact's phone calling code (same
  // detection as the flag chip in the thread). OR logic, like tags.
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);

  // Filtered-contacts count badge — on by default, restored from
  // localStorage after mount (not in the initializer, to avoid a
  // hydration mismatch between the server-rendered default and a
  // stored `false`).
  const [showFilteredCount, setShowFilteredCount] = useState(true);
  useEffect(() => {
    try {
      const stored = localStorage.getItem(SHOW_FILTERED_COUNT_STORAGE_KEY);
      // One-time reconciliation against localStorage post-mount,
      // deliberately not a lazy initializer (see comment above) to avoid
      // a hydration mismatch.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (stored !== null) setShowFilteredCount(stored === "true");
    } catch {
      // localStorage can throw in private-browsing / sandboxed contexts.
    }
  }, []);

  const handleToggleFilteredCount = useCallback((checked: boolean) => {
    setShowFilteredCount(checked);
    try {
      localStorage.setItem(SHOW_FILTERED_COUNT_STORAGE_KEY, String(checked));
    } catch {
      // Persistence is best-effort; ignore storage failures.
    }
  }, []);

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .order("last_message_at", { ascending: false });

      if (cancelled) return;

      if (error) {
        // Supabase errors have non-enumerable properties — log fields explicitly
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        return;
      }

      onConversationsLoadedRef.current(normalizeConversations(data ?? []));
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  // Country of each conversation (from the contact phone calling code),
  // computed once per list load and reused by the filter and its options.
  const countryByConversation = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of conversations) {
      const iso = getPhoneCountry(c.contact?.phone)?.iso;
      if (iso) m.set(c.id, iso);
    }
    return m;
  }, [conversations]);

  // Only countries with at least one conversation, busiest first.
  const countryOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const iso of countryByConversation.values()) {
      counts.set(iso, (counts.get(iso) ?? 0) + 1);
    }
    return Array.from(counts, ([iso, count]) => ({
      iso,
      count,
      name: countryNameFromIso(iso),
    })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [countryByConversation]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const starredTag = useMemo(
    () => tags.find((tg) => tg.name.trim().toUpperCase() === STARRED_TAG_NAME) ?? null,
    [tags]
  );
  // Optimistic star state per contact (until the list is refetched).
  const [starOverrides, setStarOverrides] = useState<Record<string, boolean>>({});
  const isStarred = useCallback(
    (c: Conversation) => {
      const id = c.contact?.id;
      if (!id || !starredTag) return false;
      if (id in starOverrides) return starOverrides[id];
      return (c.contact?.tags ?? []).some((tg) => tg.id === starredTag.id);
    },
    [starredTag, starOverrides]
  );
  const toggleStar = useCallback(
    async (c: Conversation) => {
      const contactId = c.contact?.id;
      if (!contactId) return;
      if (!starredTag) {
        toast.error(`Crea primero la etiqueta "${STARRED_TAG_NAME}" en Ajustes → Etiquetas.`);
        return;
      }
      const next = !isStarred(c);
      setStarOverrides((prev) => ({ ...prev, [contactId]: next }));
      try {
        if (next) await addContactTag(contactId, starredTag.id);
        else await deleteContactTag(contactId, starredTag.id);
      } catch (err) {
        setStarOverrides((prev) => ({ ...prev, [contactId]: !next }));
        toast.error(`No se pudo actualizar el destacado: ${err instanceof Error ? err.message : "error"}`);
      }
    },
    [starredTag, isStarred]
  );

  const filtered = useMemo(() => {
    let result = conversations;

    if (filter === "unread") {
      result = result.filter((c) => c.unread_count > 0);
    } else if (filter !== "all") {
      result = result.filter((c) => c.status === filter);
    }

    // Temporal filter — when the contact entered the inbox, based on the
    // conversation's creation time (the first time they wrote in).
    if (dateRange !== "all") {
      result = result.filter((c) => {
        if (!c.created_at) return false;
        const createdAt = new Date(c.created_at);
        if (dateRange === "today") return isToday(createdAt);
        if (dateRange === "yesterday") return isYesterday(createdAt);
        // Just that one calendar day (not a window), like Today / Yesterday.
        if (dateRange === "dayBeforeYesterday") return isSameDay(createdAt, subDays(new Date(), 2));
        // Solo el día anterior a "antes de ayer" (hace 3 días), sin los demás.
        if (dateRange === "threeDaysAgo") return isSameDay(createdAt, subDays(new Date(), 3));
        // Rolling 3-day window: today plus the previous 2 days.
        if (dateRange === "last3days") return createdAt >= subDays(startOfDay(new Date()), 2);
        // Rolling 7-day window: today plus the previous 6 days.
        return createdAt >= subDays(startOfDay(new Date()), 6);
      });
    }

    if (selectedCountries.length > 0) {
      const wanted = new Set(selectedCountries);
      result = result.filter((c) => {
        const iso = countryByConversation.get(c.id);
        return !!iso && wanted.has(iso);
      });
    }

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    return result;
  }, [conversations, filter, dateRange, search, selectedTagIds, selectedCompany, selectedCountries, countryByConversation]);

  const toggleCountry = useCallback((iso: string) => {
    setSelectedCountries((prev) =>
      prev.includes(iso) ? prev.filter((c) => c !== iso) : [...prev, iso]
    );
  }, []);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
    setSelectedCountries([]);
    setDateRange("all");
  }, []);

  const hasContactFilters =
    selectedTagIds.length > 0 ||
    selectedCompany !== null ||
    selectedCountries.length > 0 ||
    dateRange !== "all";

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);
  const activeDateFilter = DATE_RANGE_OPTIONS.find((o) => o.value === dateRange);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={handleSearchChange}
            placeholder={t("searchPlaceholder")}
            className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center justify-center h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted">
                {activeFilter?.label ?? t("filterAll")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Temporal filter (issue: agents want to see who just came in
              without scanning the whole list) — filters conversations by
              when the contact first entered, i.e. `conversation.created_at`. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                dateRange !== "all"
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Calendar className="h-3 w-3" />
              {dateRange === "all" ? t("dateFilterLabel") : activeDateFilter?.label}
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            {/* Más ancha y ajustable (esquina inferior derecha): cada opción en una sola fila. */}
            <DropdownMenuContent
              align="start"
              className="w-auto min-w-52 max-w-[90vw] resize-x overflow-auto border-border bg-popover"
            >
              {DATE_RANGE_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setDateRange(opt.value)}
                  className={cn(
                    "whitespace-nowrap text-sm",
                    dateRange === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {countryOptions.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCountries.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Globe className="h-3 w-3" />
                {t("country")}
                {selectedCountries.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedCountries.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-72 w-60 border-border bg-popover"
              >
                {countryOptions.map((co) => (
                  <DropdownMenuCheckboxItem
                    key={co.iso}
                    checked={selectedCountries.includes(co.iso)}
                    onCheckedChange={() => toggleCountry(co.iso)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <CountryFlag iso={co.iso} />
                      <span className="truncate">{co.name}</span>
                      <span className="ml-auto pl-2 text-[11px] tabular-nums text-muted-foreground">
                        {co.count}
                      </span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Quick stats — live count of conversations matching the
              active filters (status, date range, tags, company, search),
              so agents can see e.g. how many contacts came in "Today" or
              "Last 3 days" without scrolling the list. The switch lets
              agents who don't want it hide the badge; the preference is
              device-scoped, like the tags-panel prefs above. */}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {showFilteredCount && (
              <span
                title={t("filteredCountTooltip")}
                className="inline-flex h-6 items-center rounded-full bg-muted px-2 text-[11px] font-medium text-foreground"
              >
                {t("filteredCount", { count: filtered.length })}
              </span>
            )}
            <Switch
              checked={showFilteredCount}
              onCheckedChange={handleToggleFilteredCount}
              aria-label={t("toggleFilteredCount")}
              title={t("toggleFilteredCount")}
            />
          </div>
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {dateRange !== "all" && (
              <button
                onClick={() => setDateRange("all")}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{activeDateFilter?.label}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            {selectedCountries.map((iso) => (
              <button
                key={iso}
                onClick={() => toggleCountry(iso)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <CountryFlag iso={iso} />
                <span className="max-w-24 truncate">
                  {countryOptions.find((co) => co.iso === iso)?.name ?? iso}
                </span>
                <X className="h-3 w-3" />
              </button>
            ))}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                isStarred={isStarred(conv)}
                onToggleStar={toggleStar}
                onSelect={handleSelect}
                t={t}
              />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  isStarred: boolean;
  onToggleStar: (conversation: Conversation) => void;
  onSelect: (conversation: Conversation) => void;
  t: ReturnType<typeof useTranslations>;
}

/** flagcdn PNG (Windows does not render emoji flags) — same source as the thread country chip. */
function CountryFlag({ iso }: { iso: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`https://flagcdn.com/w40/${iso.toLowerCase()}.png`}
      alt=""
      width={16}
      height={12}
      loading="lazy"
      className="h-3 w-4 shrink-0 rounded-[2px] object-cover shadow-[0_0_0_0.5px_rgba(0,0,0,0.25)]"
    />
  );
}

function ConversationItem({
  conversation,
  isActive,
  isStarred,
  onToggleStar,
  onSelect,
  t,
}: ConversationItemProps) {
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        addSuffix: false,
      })
    : "";

  return (
    <div className="group relative">
    <button
      onClick={handleClick}
      className={cn(
        "flex w-full items-start gap-3 py-3 pl-3 pr-9 text-left transition-colors hover:bg-muted/50",
        // Destacado: borde y fondo naranja para encontrarlo de un vistazo.
        isStarred && !isActive && "border-l-4 border-orange-500 bg-orange-500/15 hover:bg-orange-500/20",
        // Contacto abierto: borde y fondo morado (color del CRM) para ubicarlo de un vistazo.
        isActive && "border-l-4 border-primary bg-primary/15 hover:bg-primary/20"
      )}
    >
      {/* Avatar: en el contacto abierto, círculo morado (color del CRM) con la letra
          blanca y contorno negro (para que no se pierda sobre el morado). */}
      {isStarred ? (
        // Destacado: el círculo se convierte en una estrella naranja, con la
        // letra blanca y contorno negro.
        <div
          className="flex h-11 w-11 shrink-0 -ml-0.5 -mt-0.5 items-center justify-center"
          style={{ filter: "drop-shadow(0 0 1px #000) drop-shadow(0 1px 2px rgba(0,0,0,0.35))" }}
          title="Destacado"
        >
          <div
            className="flex h-11 w-11 items-center justify-center bg-orange-500 pt-1 text-sm font-extrabold text-white"
            style={{ clipPath: STAR_CLIP, textShadow: LETTER_OUTLINE }}
          >
            {contact?.avatar_url ? (
              <img src={contact.avatar_url} alt={displayName} className="h-11 w-11 object-cover" />
            ) : (
              initials
            )}
          </div>
        </div>
      ) : (
      <div
        className={cn(
          "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-medium",
          isActive
            ? "bg-primary text-base font-extrabold text-white ring-2 ring-primary/70 ring-offset-2 ring-offset-background"
            : // Al pasar el mouse por el contacto, solo el contorno del círculo se pone naranja.
              "bg-muted text-foreground ring-orange-500 transition-shadow group-hover:ring-2"
        )}
        style={isActive ? { textShadow: LETTER_OUTLINE } : undefined}
      >
        {contact?.avatar_url ? (
          <img
            src={contact.avatar_url}
            alt={displayName}
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
      </div>
      )}

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className={cn("truncate text-sm text-foreground", isActive || isStarred ? "font-bold" : "font-medium")}>
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo}</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            )}
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                STATUS_COLORS[conversation.status]
              )}
              title={conversation.status}
            />
          </div>
        </div>
      </div>
    </button>
    {/* Botón Destacar: estrella siempre visible; naranja y rellena si está destacado. */}
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggleStar(conversation);
      }}
      title={isStarred ? "Quitar destacado" : "Destacar contacto"}
      aria-label={isStarred ? "Quitar destacado" : "Destacar contacto"}
      aria-pressed={isStarred}
      className={cn(
        "absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full transition-colors hover:bg-orange-500/20"
      )}
    >
      <Star
        className={cn(
          "h-5 w-5 transition-colors",
          isStarred
            ? "fill-orange-500 text-orange-500"
            : "text-foreground/45 hover:text-orange-400"
        )}
        strokeWidth={2.25}
      />
    </button>
    </div>
  );
}
