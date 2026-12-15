"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Gift } from "lucide-react";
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
import { POSTSALE_OFFERS, type PostsaleOffer } from "@/lib/notes/postsale-offers";
import { PostsaleCard } from "@/components/notes/postsale-card";

/**
 * Botón 🎁 del encabezado del chat: muestra las ofertas de POSTVENTA
 * (sección Postventa) del país del contacto y abre la tarjeta elegida
 * con botones "Enviar" que mandan cada texto directo a esta conversación.
 * El país se toma igual que en el botón % (número de prueba simulado o
 * prefijo del teléfono).
 */
export function PostsaleSendMenu({
  phone,
  onSendText,
}: {
  phone: string | null | undefined;
  onSendText: (text: string) => Promise<boolean>;
}) {
  const simulatedIso = useSimulatedCountry(phone);
  const iso = useMemo(
    () => (simulatedIso ?? getPhoneCountry(phone)?.iso ?? null)?.toUpperCase() ?? null,
    [phone, simulatedIso],
  );
  const countryName = iso ? countryNameFromIso(iso) : null;
  const offers = useMemo(() => POSTSALE_OFFERS.filter((o) => o.iso.toUpperCase() === iso), [iso]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [selected, setSelected] = useState<PostsaleOffer | null>(null);

  return (
    <>
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger
          aria-label="Ofertas de postventa"
          title="Ofertas de postventa"
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground",
            offers.length > 0 ? "text-primary" : "text-muted-foreground",
          )}
        >
          <Gift className="h-4 w-4" />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 p-2">
          <div className="flex items-center gap-2 px-1 pb-1">
            {iso && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`https://flagcdn.com/w40/${iso.toLowerCase()}.png`} alt="" className="h-3.5 w-auto rounded-sm" />
            )}
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Postventa · {countryName ?? "País desconocido"}
            </p>
          </div>
          {offers.length === 0 ? (
            <div className="space-y-2 px-1 py-1 text-sm text-muted-foreground">
              <p>Todavía no hay ofertas de postventa para este país.</p>
              <Link href="/postventa" className="text-primary hover:underline">
                Ver Postventa
              </Link>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {offers.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setSelected(o);
                  }}
                  className="flex items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
                >
                  <span className="min-w-0 truncate font-semibold text-foreground">{o.product}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {o.offerPrice} {o.currency}
                  </span>
                </button>
              ))}
            </div>
          )}
        </PopoverContent>
      </Popover>

      <Dialog open={!!selected} onOpenChange={(v) => !v && setSelected(null)}>
        <DialogContent className="max-h-[90vh] overflow-x-hidden overflow-y-auto p-3 sm:max-w-xl sm:p-4 [&>*]:min-w-0">
          <DialogHeader>
            <DialogTitle>Enviar oferta de postventa</DialogTitle>
            <DialogDescription>
              Cada botón «Enviar» manda ese texto a este chat. Con la «Oferta» basta: al cliente le
              llegan los botones Sí / No y, si acepta, el enlace de compra.
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <PostsaleCard offer={selected} mode="send" onSend={onSendText} className="border-0 p-0" />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
