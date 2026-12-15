"use client";

import { Gift } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PostsaleOffer } from "@/lib/notes/postsale-offers";
import { ActionBox, type Mode } from "@/components/notes/discount-card";

/**
 * Tarjeta de oferta de postventa. Mismo diseño que las tarjetas de
 * descuento de Notas:
 * - `mode="copy"` (sección Postventa): los botones copian el texto.
 * - `mode="send"` (botón 🎁 del encabezado del chat): los botones lo
 *   envían directo al chat abierto.
 */
export function PostsaleCard({
  offer,
  mode = "copy",
  onSend,
  className,
}: {
  offer: PostsaleOffer;
  mode?: Mode;
  onSend?: (text: string) => Promise<boolean>;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4", className)}>
      <div className="flex min-w-0 items-start justify-between gap-3 rounded-lg border border-border p-2.5 sm:gap-4 sm:p-3">
        <div className="min-w-0 space-y-0.5 text-[13px] sm:text-sm">
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-primary">
            <Gift className="h-3.5 w-3.5" /> Oferta para clientes
          </p>
          <p className="text-[20px] font-bold leading-tight text-foreground sm:text-[24px]">
            {offer.product}
          </p>
          <p className="text-muted-foreground">{offer.subtitle}</p>
          <p className="pt-1 text-foreground">
            <span className="text-muted-foreground line-through">
              {offer.regularPrice} {offer.currency}
            </span>{" "}
            <span className="text-[18px] font-semibold text-white sm:text-[20px] [html[data-mode=light]_&]:text-foreground">
              {offer.offerPrice} {offer.currency}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">{offer.country}</p>
        </div>
        {/* flagcdn: Windows no muestra las banderas emoji. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`https://flagcdn.com/w80/${offer.iso.toLowerCase()}.png`}
          alt={`Bandera de ${offer.country}`}
          className="h-7 w-auto shrink-0 rounded border border-border sm:h-10"
        />
      </div>

      <ActionBox label="Oferta (envía la pregunta Sí / No)" text={offer.offerText} mode={mode} onSend={onSend}>
        {offer.offerText.split("\n").map((line, i) =>
          /^~.+~/.test(line) ? (
            <p key={i} className="mt-1">
              <span className="text-muted-foreground line-through">{offer.regularPrice}</span>{" "}
              <span className="font-semibold">{line.replace(/^~[^~]+~\s*/, "")}</span>
            </p>
          ) : (
            <p key={i}>{line.replace(/\*/g, "")}</p>
          ),
        )}
      </ActionBox>

      <ActionBox label="Disparador del enlace de compra" text={offer.trigger} mode={mode} onSend={onSend}>
        {offer.trigger}
      </ActionBox>

      <ActionBox label="Enlace de la oferta" text={offer.link} mode={mode} onSend={onSend}>
        <a
          href={offer.link}
          target="_blank"
          rel="noreferrer"
          className="break-all text-primary underline-offset-2 hover:underline"
        >
          {offer.link}
        </a>
      </ActionBox>
    </div>
  );
}
