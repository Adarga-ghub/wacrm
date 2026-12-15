"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BadgePercent, Loader2, TimerOff } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { countryNameFromIso, getPhoneCountry } from "@/lib/whatsapp/phone-country";
import { useSimulatedCountry } from "@/components/agents/use-ai-agents";
import { DISCOUNT_NOTES, type DiscountNote } from "@/lib/notes/discount-notes";
import { DiscountCard } from "@/components/notes/discount-card";
import {
  DISCOUNT_EXPIRY_DEFAULT_MINUTES,
  discountExpiryMessage,
} from "@/lib/payments/discount-expiry";

function formatLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Botón "%" del encabezado del chat: muestra los descuentos (sección
 * Notas) del país del contacto y abre la tarjeta elegida con botones
 * "Enviar" que mandan cada texto directo a esta conversación.
 *
 * El país sale igual que la etiqueta de país del chat: el número de
 * prueba simulado (AI Agents → Números de prueba) o el prefijo del
 * teléfono.
 *
 * Abajo, "Desactivar oferta": envía al cliente el aviso de que su
 * descuento vence en N minutos (10 por defecto, editable) y arranca la
 * cuenta regresiva. Al vencer, ese cliente ya no puede ABRIR sus
 * enlaces de descuento (ver src/lib/payments/discount-expiry.ts); quien
 * ya estaba en la página pagando conserva el descuento.
 */
export function DiscountSendMenu({
  contactId,
  phone,
  onSendText,
}: {
  contactId: string | null | undefined;
  phone: string | null | undefined;
  /** Envía un texto al chat abierto; true si salió bien. */
  onSendText: (text: string) => Promise<boolean>;
}) {
  const simulatedIso = useSimulatedCountry(phone);
  const iso = useMemo(
    () => (simulatedIso ?? getPhoneCountry(phone)?.iso ?? null)?.toUpperCase() ?? null,
    [phone, simulatedIso],
  );
  const countryName = iso ? countryNameFromIso(iso) : null;
  const notes = useMemo(
    () =>
      DISCOUNT_NOTES.filter((n) => n.iso.toUpperCase() === iso).sort(
        (a, b) => a.percent - b.percent,
      ),
    [iso],
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [selected, setSelected] = useState<DiscountNote | null>(null);

  // ---- Cuenta regresiva del descuento de este contacto ----
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [minutes, setMinutes] = useState(String(DISCOUNT_EXPIRY_DEFAULT_MINUTES));
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!contactId) return;
    let cancelled = false;
    fetch(`/api/contacts/${contactId}/discount-expiry`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { expires_at?: string | null } | null) => {
        if (!cancelled) setExpiresAt(d?.expires_at ? new Date(d.expires_at).getTime() : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      setExpiresAt(null);
    };
  }, [contactId]);

  const running = expiresAt != null && expiresAt > now;
  useEffect(() => {
    if (expiresAt == null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  const startCountdown = useCallback(async () => {
    if (!contactId || busy) return;
    const n = Math.round(Number(minutes));
    if (!Number.isFinite(n) || n < 1) {
      toast.error("Escribe los minutos (1 o más)");
      return;
    }
    setBusy(true);
    try {
      const sent = await onSendText(discountExpiryMessage(n));
      if (!sent) return;
      const r = await fetch(`/api/contacts/${contactId}/discount-expiry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minutes: n }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(d.error || "No se pudo activar la cuenta regresiva");
        return;
      }
      setNow(Date.now());
      setExpiresAt(new Date(d.expires_at).getTime());
      toast.success(`La oferta se desactivará en ${n} min`);
    } finally {
      setBusy(false);
    }
  }, [busy, contactId, minutes, onSendText]);

  const clearCountdown = useCallback(async () => {
    if (!contactId || busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/contacts/${contactId}/discount-expiry`, { method: "DELETE" });
      if (!r.ok) {
        toast.error("No se pudo cambiar la oferta");
        return;
      }
      setExpiresAt(null);
      toast.success("Oferta activa de nuevo para este cliente");
    } finally {
      setBusy(false);
    }
  }, [busy, contactId]);

  return (
    <>
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger
          aria-label="Enviar descuento"
          title="Enviar descuento"
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground",
            notes.length > 0 ? "text-primary" : "text-muted-foreground",
            running && "w-auto gap-1 px-1.5 text-amber-500",
            expiresAt != null && !running && "text-red-400",
          )}
        >
          <BadgePercent className="h-4 w-4" />
          {running && (
            <span className="text-[11px] font-semibold tabular-nums">
              {formatLeft(expiresAt - now)}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 p-2">
          <div className="flex items-center gap-2 px-1 pb-1">
            {iso && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`https://flagcdn.com/w40/${iso.toLowerCase()}.png`}
                alt=""
                className="h-3.5 w-auto rounded-sm"
              />
            )}
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Descuentos · {countryName ?? "País desconocido"}
            </p>
          </div>
          {notes.length === 0 ? (
            <div className="space-y-2 px-1 py-1 text-sm text-muted-foreground">
              <p>Todavía no hay descuentos para este país.</p>
              <Link href="/notas" className="text-primary hover:underline">
                Ver Notas
              </Link>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {notes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setSelected(n);
                  }}
                  className="flex items-center justify-between rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
                >
                  <span className="font-semibold text-foreground">
                    Descuento del {n.percent}%
                  </span>
                  <span className="text-xs text-muted-foreground">{n.offerPrice}</span>
                </button>
              ))}
            </div>
          )}

          {contactId && (
            <div className="mt-1 space-y-2 border-t border-border px-1 pt-2">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <TimerOff className="h-3.5 w-3.5" /> Desactivar oferta
              </p>
              {running ? (
                <>
                  <p className="text-sm text-foreground">
                    Se desactiva en{" "}
                    <span className="font-semibold tabular-nums text-amber-500">
                      {formatLeft(expiresAt - now)}
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={clearCountdown}
                    disabled={busy}
                    className="w-full rounded-md border border-border px-2 py-1.5 text-sm hover:bg-muted disabled:opacity-60"
                  >
                    Mantener oferta
                  </button>
                </>
              ) : expiresAt != null ? (
                <>
                  <p className="text-sm text-red-400">Oferta desactivada para este cliente.</p>
                  <button
                    type="button"
                    onClick={clearCountdown}
                    disabled={busy}
                    className="w-full rounded-md border border-border px-2 py-1.5 text-sm hover:bg-muted disabled:opacity-60"
                  >
                    Reactivar oferta
                  </button>
                </>
              ) : (
                <>
                  <label className="flex items-center gap-2 text-sm text-foreground">
                    En
                    <input
                      type="number"
                      min={1}
                      value={minutes}
                      onChange={(e) => setMinutes(e.target.value)}
                      className="h-8 w-16 rounded-md border border-border bg-background px-2 text-sm"
                    />
                    minutos
                  </label>
                  <button
                    type="button"
                    onClick={startCountdown}
                    disabled={busy}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-primary px-2 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                  >
                    {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Avisar y desactivar
                  </button>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    Envía: «{discountExpiryMessage(Math.max(1, Math.round(Number(minutes)) || DISCOUNT_EXPIRY_DEFAULT_MINUTES))}»
                  </p>
                </>
              )}
            </div>
          )}
        </PopoverContent>
      </Popover>

      <Dialog open={!!selected} onOpenChange={(v) => !v && setSelected(null)}>
        <DialogContent className="max-h-[90vh] overflow-x-hidden overflow-y-auto p-3 sm:max-w-xl sm:p-4 [&>*]:min-w-0">
          <DialogHeader>
            <DialogTitle>Enviar descuento</DialogTitle>
            <DialogDescription>
              Cada botón «Enviar» manda ese texto a este chat. Con la «Oferta del
              descuento» basta: al cliente le llegan los botones para aceptarlo.
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <DiscountCard note={selected} mode="send" onSend={onSendText} className="border-0 p-0" />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
