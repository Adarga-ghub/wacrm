"use client";

import { Gift } from "lucide-react";
import { POSTSALE_OFFERS } from "@/lib/notes/postsale-offers";
import { PostsaleCard } from "@/components/notes/postsale-card";

export default function PostventaPage() {
  return (
    <div>
      <div className="flex items-center gap-2">
        <Gift className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Postventa</h1>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Ofertas para quien acaba de comprar. Copia los textos y pégalos en WhatsApp, o envíalos
        directo desde el chat con el botón 🎁 del encabezado del Inbox. Con la «Oferta» basta: al
        cliente le llegan los botones Sí / No y, si acepta, el enlace de compra.
      </p>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        {POSTSALE_OFFERS.map((offer) => (
          <PostsaleCard key={offer.id} offer={offer} mode="copy" />
        ))}
      </div>
    </div>
  );
}
