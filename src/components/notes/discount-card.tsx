"use client";

import { useState } from "react";
import { Check, Copy, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { offerMessage, type DiscountNote } from "@/lib/notes/discount-notes";

/**
 * Tarjeta de descuento (diagrama del usuario): encabezado con país,
 * descuento, precio y bandera, y tres cajas con su botón.
 *
 * - `mode="copy"` (sección Notas): el botón copia el texto.
 * - `mode="send"` (encabezado del Inbox): el botón lo envía directo al
 *   chat abierto con `onSend`.
 */
type Mode = "copy" | "send";

function ActionBox({
  label,
  text,
  mode,
  onSend,
  children,
}: {
  label: string;
  text: string;
  mode: Mode;
  onSend?: (text: string) => Promise<boolean>;
  children: React.ReactNode;
}) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");

  const run = async () => {
    if (state === "busy") return;
    if (mode === "copy") {
      try {
        await navigator.clipboard.writeText(text);
        setState("done");
        toast.success("Copiado");
      } catch {
        toast.error("No se pudo copiar");
        return;
      }
    } else {
      if (!onSend) return;
      setState("busy");
      const ok = await onSend(text);
      setState(ok ? "done" : "idle");
      if (!ok) return;
      toast.success("Enviado");
    }
    setTimeout(() => setState("idle"), 2000);
  };

  const idleIcon = mode === "copy" ? <Copy className="h-4 w-4" /> : <Send className="h-4 w-4" />;
  const idleLabel = mode === "copy" ? "Copiar" : "Enviar";
  const doneLabel = mode === "copy" ? "Copiado" : "Enviado";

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
        onClick={run}
        disabled={state === "busy"}
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 self-end rounded-md border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-70",
          state === "done"
            ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-400"
            : mode === "send"
              ? "border-primary/60 bg-primary text-primary-foreground hover:bg-primary/90"
              : "border-border bg-card text-foreground hover:bg-muted",
        )}
      >
        {state === "busy" ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : state === "done" ? (
          <Check className="h-4 w-4" />
        ) : (
          idleIcon
        )}
        {state === "done" ? doneLabel : idleLabel}
      </button>
    </div>
  );
}

export function DiscountCard({
  note,
  mode = "copy",
  onSend,
  className,
}: {
  note: DiscountNote;
  mode?: Mode;
  /** Solo en `mode="send"`: envía el texto al chat; devuelve true si salió bien. */
  onSend?: (text: string) => Promise<boolean>;
  className?: string;
}) {
  return (
    <div className={cn("space-y-3 rounded-xl border border-border bg-card p-4", className)}>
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
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`https://flagcdn.com/w80/${note.iso.toLowerCase()}.png`}
          alt={`Bandera de ${note.country}`}
          className="h-10 w-auto shrink-0 rounded border border-border"
        />
      </div>

      <ActionBox label="Oferta del descuento" text={offerMessage(note)} mode={mode} onSend={onSend}>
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
      </ActionBox>

      <ActionBox label="Disparador de la automatización" text={note.trigger} mode={mode} onSend={onSend}>
        {note.trigger}
      </ActionBox>

      <ActionBox label="Enlace de la oferta" text={note.link} mode={mode} onSend={onSend}>
        <a
          href={note.link}
          target="_blank"
          rel="noreferrer"
          className="text-primary underline-offset-2 hover:underline"
        >
          {note.link}
        </a>
      </ActionBox>
    </div>
  );
}
