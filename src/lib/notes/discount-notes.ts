/**
 * Tarjetas de descuento de la sección "Notas" (menú lateral, debajo de
 * AI Agents). Cada tarjeta tiene textos listos para copiar y pegar en
 * WhatsApp. Para agregar un país o un descuento nuevo, añade un objeto
 * a DISCOUNT_NOTES.
 *
 * IMPORTANTE: `trigger` debe coincidir con la palabra clave de la
 * automatización del CRM que envía el botón con el enlace de pago
 * (p. ej. "CO · 50% DESCUENTO - Ir a Comprar"). Si cambias uno, cambia
 * el otro. NO uses la palabra "botón" en el disparador: la automatización
 * general "CALL TO ACTION BUTTON" se activa con esa palabra y enviaría
 * también el botón en dólares.
 */
export interface DiscountNote {
  id: string;
  /** Nombre del país tal como se muestra en la tarjeta. */
  country: string;
  /** Código ISO de 2 letras, para la bandera. */
  iso: string;
  /** Porcentaje de descuento, p. ej. 40. */
  percent: number;
  /** Precio regular (se muestra tachado), p. ej. "35.000". */
  regularPrice: string;
  /** Precio con descuento, p. ej. "20.999". */
  offerPrice: string;
  /** Qué incluye la oferta. */
  offer: string;
  /** Texto exacto que dispara la automatización del botón de compra. */
  trigger: string;
  /** Enlace de pago de este descuento. */
  link: string;
}

export const DISCOUNT_NOTES: DiscountNote[] = [
  {
    id: "co-50",
    country: "Colombia",
    iso: "CO",
    percent: 50,
    regularPrice: "35.000",
    offerPrice: "17.499",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    trigger:
      "Adquiere el libro de actividades bíblicas con un 50% de descuento haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-co-50",
  },
  {
    id: "co-40",
    country: "Colombia",
    iso: "CO",
    percent: 40,
    regularPrice: "35.000",
    offerPrice: "20.999",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    trigger:
      "Adquiere el libro de actividades bíblicas con un 40% de descuento haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-co-40",
  },
  {
    // República Dominicana: un solo descuento (33% → 399 DOP; 599 regular).
    id: "rd-33",
    country: "República Dominicana",
    iso: "DO",
    percent: 33,
    regularPrice: "599",
    offerPrice: "399",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    trigger:
      "Adquiere el libro de actividades bíblicas con un 33% de descuento haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-rd-33",
  },
];

/**
 * Texto de "Oferta del descuento" para pegar en WhatsApp. El precio
 * regular va entre virgulillas (~35.000~) para que WhatsApp lo tache.
 */
export function offerMessage(n: DiscountNote): string {
  return `¿Lo podrías adquirir ahora, si te lo doy con un ${n.percent}% de descuento?\n~${n.regularPrice}~ ${n.offerPrice}`;
}
