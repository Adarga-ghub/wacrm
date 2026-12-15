"use client"

import { useState } from "react"
import { toast } from "sonner"
import { AlertTriangle, Banknote, BookOpen, CreditCard, Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"

/**
 * Ícono de la tarjeta del encabezado del chat. Antes generaba un enlace
 * de pago ("Charge this contact"); por pedido del usuario ahora sirve
 * para mover a mano, en 2-3 clics, las dos automatizaciones de pago por
 * transferencia cuando el agente de IA está apagado en ese chat:
 *
 * 1. "Enviar datos de transferencia": manda un texto con la frase
 *    "te paso mis datos bancarios", que activa la automatización
 *    "RD · TRANSFERENCIA - Pregunta: ¿envío los datos? (botones)".
 * 2. "Enviar acceso a los libros": muestra casillas con los libros (BOOKS)
 *    y, tras CONFIRMAR, manda un mensaje por libro marcado. Cada mensaje
 *    contiene la frase clave de su automatización "COMPROBANTE - Enviar
 *    acceso a descargar (…)", que envía el botón de descarga. El de
 *    Actividades Bíblicas además marca PEDIDO FINALIZADO y avisa la
 *    compra a Meta.
 *
 * Si se cambian estos textos, deben seguir conteniendo esas frases
 * clave (las palabras clave de las automatizaciones). Nunca uses la
 * palabra "botón": activa la automatización general de pago en dólares.
 */
const TRANSFER_DATA_MESSAGE =
  "¡Con gusto! Ahora te paso mis datos bancarios para que puedas realizar la transferencia. 🙏"
const BOOKS = [
  {
    id: "actividades",
    title: "Libro de Actividades Bíblicas Adarga",
    // Automatización "COMPROBANTE - Enviar acceso a descargar (transferencia)".
    message: "Muchísimas gracias por tu compra. Aquí tienes el acceso para que descargues tu libro.",
  },
  {
    id: "que-haria-jesus",
    title: "Y ahora, ¿Qué haría Jesús?",
    // Automatización "COMPROBANTE - Enviar acceso a descargar (Y ahora, ¿Qué haría Jesús?)".
    message: "Aquí tienes el acceso para descargar Y ahora, ¿Qué haría Jesús? 📚✨",
  },
  {
    id: "dulces-suenos",
    title: "Dulces Sueños con Jesús",
    // Automatización "COMPROBANTE - Enviar acceso a descargar (Dulces Sueños con Jesús)".
    message: "Aquí tienes el acceso para descargar Dulces Sueños con Jesús 📚✨",
  },
] as const
type BookId = (typeof BOOKS)[number]["id"]

export function ChargeFromConversationDialog({
  contactId,
  conversationId,
}: {
  contactId: string
  conversationId: string
}) {
  void contactId
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState<"transfer" | "books" | null>(null)
  const [confirmBooks, setConfirmBooks] = useState(false)
  const [picked, setPicked] = useState<BookId[]>([])

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) {
      setConfirmBooks(false)
      setPicked([])
    }
  }

  async function sendText(text: string): Promise<boolean> {
    const res = await fetch("/api/whatsapp/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversation_id: conversationId, message_type: "text", content_text: text }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      toast.error(`No se pudo enviar: ${data.error || `HTTP ${res.status}`}`)
      return false
    }
    return true
  }

  async function send(kind: "transfer" | "books") {
    if (sending) return
    if (kind === "books" && picked.length === 0) return
    setSending(kind)
    try {
      if (kind === "transfer") {
        if (!(await sendText(TRANSFER_DATA_MESSAGE))) return
        toast.success("Datos de transferencia en camino")
      } else {
        // Uno por libro, en el orden de la lista; si uno falla, se detiene.
        for (const book of BOOKS.filter((b) => picked.includes(b.id))) {
          if (!(await sendText(book.message))) return
        }
        toast.success(picked.length === 1 ? "Acceso al libro en camino" : "Accesos a los libros en camino")
      }
      setConfirmBooks(false)
      setPicked([])
      setOpen(false)
    } finally {
      setSending(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <button
            type="button"
            aria-label="Transferencia y entrega"
            title="Transferencia y entrega"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <CreditCard className="h-3.5 w-3.5" />
          </button>
        }
      />
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Transferencia y entrega</DialogTitle>
          <DialogDescription>
            Para cuando la IA está apagada en este chat: cada botón envía el mensaje que activa
            su automatización.
          </DialogDescription>
        </DialogHeader>

        {confirmBooks ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm font-semibold text-foreground">¿Qué accesos quieres enviar?</p>
              {BOOKS.map((book) => {
                const checked = picked.includes(book.id)
                return (
                  <label
                    key={book.id}
                    className={
                      "flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm transition-colors " +
                      (checked ? "border-emerald-500/60 bg-emerald-500/10" : "border-border hover:bg-muted")
                    }
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!!sending}
                      onChange={(e) =>
                        setPicked((prev) =>
                          e.target.checked ? [...prev, book.id] : prev.filter((x) => x !== book.id),
                        )
                      }
                      className="h-4 w-4 shrink-0 accent-emerald-600"
                    />
                    <span className="font-medium text-foreground">{book.title}</span>
                  </label>
                )
              })}
            </div>
            <div className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
              <p className="text-sm text-muted-foreground">
                Envíalo solo si ya confirmaste el pago. El cliente recibirá el botón de descarga de
                cada libro marcado.
              </p>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="outline" onClick={() => setConfirmBooks(false)} disabled={!!sending}>
                No, volver
              </Button>
              <Button
                onClick={() => send("books")}
                disabled={!!sending || picked.length === 0}
                className="bg-emerald-600 text-white hover:bg-emerald-600/90"
              >
                {sending === "books" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {picked.length > 1 ? `Sí, enviar ${picked.length} accesos` : "Sí, enviar acceso"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => send("transfer")}
              disabled={!!sending}
              className="flex w-full items-start gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted disabled:opacity-60"
            >
              {sending === "transfer" ? (
                <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-primary" />
              ) : (
                <Banknote className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              )}
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">
                  Enviar datos de transferencia
                </span>
                <span className="block text-xs text-muted-foreground">
                  Cuando el cliente pide pagar por transferencia. Le llegan los botones para
                  recibir los datos de Banreservas.
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setConfirmBooks(true)}
              disabled={!!sending}
              className="flex w-full items-start gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted disabled:opacity-60"
            >
              <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">
                  Enviar acceso a los libros
                </span>
                <span className="block text-xs text-muted-foreground">
                  Eliges qué libros enviar (Actividades Bíblicas, ¿Qué haría Jesús?, Dulces Sueños). Pide
                  confirmación antes de enviarse.
                </span>
              </span>
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
