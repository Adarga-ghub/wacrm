"use client";

import { StickyNote } from "lucide-react";
import { DISCOUNT_NOTES } from "@/lib/notes/discount-notes";
import { DiscountCard } from "@/components/notes/discount-card";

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
        tachado. También puedes enviarlos directo desde el chat con el botón %
        del encabezado del Inbox.
      </p>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        {DISCOUNT_NOTES.map((note) => (
          <DiscountCard key={note.id} note={note} mode="copy" />
        ))}
      </div>
    </div>
  );
}
