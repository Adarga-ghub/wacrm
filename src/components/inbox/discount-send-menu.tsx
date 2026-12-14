"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { BadgePercent } from "lucide-react";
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

/**
 * Botón "%" del encabezado del chat: muestra los descuentos (sección
 * Notas) del país del contacto y abre la tarjeta elegida con botones
 * "Enviar" que mandan cada texto directo a esta conversación.
 *
 * El país sale igual que la etiqueta de país del chat: el número de
 * prueba simulado (AI Agents → Números de prueba) o el prefijo del
 * teléfono.
 */
export function DiscountSendMenu({
  phone,
  onSendText,
}: {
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

  return (
    <>
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger
          aria-label="Enviar descuento"
          title="Enviar descuento"
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground",
            notes.length > 0 ? "text-primary" : "text-muted-foreground",
          )}
        >
          <BadgePercent className="h-4 w-4" />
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
