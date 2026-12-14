"use client";

import { useState } from "react";
import { Check, Copy, StickyNote } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  DISCOUNT_NOTES,
  offerMessage,
  type DiscountNote,
} from "@/lib/notes/discount-notes";

/** Caja con un texto y su botón "Copiar" (como en el diagrama). */
function CopyBox({
  label,
  copyText,
  children,
}: {
  label: string;
  copyText: string;
  children: React.ReactNode;
}) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      toast.success("Copiado");
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("No se pudo copiar");
    }
  };

  return (
    <div className="flex items-start gap-3 rounded-lg border border-border bg-background/50 p-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </p>
        <div className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">
          {children}
        </div>
      </div>
      <button
        type="button"
        onClick={onCopy}
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 self-end rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
          copied
            ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-400"
            : "border-border bg-card text-foreground hover:bg-muted",
        )}
      >
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        {copied ? "Copiado" : "Copiar"}
      </button>
    </div>
  );
}

function DiscountCard({ note }: { note: DiscountNote }) {
  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      {/* Encabezado: país, descuento, precio regular, oferta + bandera */}
      <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-3">
        <div className="space-y-0.5 text-sm">
          {/* +10 px sobre el tamaño original (16 → 26 y 14 → 24). Descuento en
              blanco (en tema claro, color de texto normal para que se lea). */}
          <p className="text-[26px] font-bold leading-tight text-foreground">
            {note.country}
          </p>
          <p className="text-[24px] font-semibold leading-tight text-white [html[data-mode=light]_&]:text-foreground">
            {note.percent}% de descuento
          </p>
          <p className="text-muted-foreground">
            Precio regular:{" "}
            <span className="line-through">{note.regularPrice}</span>
          </p>
          <p className="text-foreground">
            <span className="text-muted-foreground">Oferta:</span> {note.offer}
          </p>
        </div>
        {/* flagcdn: Windows no muestra las banderas emoji. */}
        <img
          src={`https://flagcdn.com/w80/${note.iso.toLowerCase()}.png`}
          alt={`Bandera de ${note.country}`}
          className="h-10 w-auto shrink-0 rounded border border-border"
        />
      </div>

      <CopyBox label="Oferta del descuento" copyText={offerMessage(note)}>
        <p>
          ¿Lo podrías adquirir ahora, si te lo doy con un {note.percent}% de
          descuento?
        </p>
        <p className="mt-1">
          <span className="text-muted-foreground line-through">
            {note.regularPrice}
          </span>{" "}
          <span className="font-semibold">{note.offerPrice}</span>
        </p>
      </CopyBox>

      <CopyBox label="Disparador de la automatización" copyText={note.trigger}>
        {note.trigger}
      </CopyBox>

      <CopyBox label="Enlace de la oferta" copyText={note.link}>
        <a
          href={note.link}
          target="_blank"
          rel="noreferrer"
          className="text-primary underline-offset-2 hover:underline"
        >
          {note.link}
        </a>
      </CopyBox>
    </div>
  );
}

export default function NotasPage() {
  return (
    <div>
      <div className="flex items-center gap-2">
        <StickyNote className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          Notas
        </h1>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Descuentos listos para copiar y pegar en WhatsApp. El precio regular se
        copia entre virgulillas (~35.000~) para que WhatsApp lo muestre
        tachado.
      </p>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        {DISCOUNT_NOTES.map((note) => (
          <DiscountCard key={note.id} note={note} />
        ))}
      </div>
    </div>
  );
}
