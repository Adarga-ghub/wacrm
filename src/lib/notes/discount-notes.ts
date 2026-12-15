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
 *
 * La automatización "Pregunta: ¿aceptas el descuento?" de cada tarjeta se
 * dispara con la línea de precios de `offerMessage` ("~35.000~ 17.499"),
 * no con "si te lo doy con un 50% de descuento", que se repite entre
 * países. Si cambias un precio aquí, cambia también esa palabra clave.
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
  {
    id: "mx-50",
    country: "México",
    iso: "MX",
    percent: 50,
    regularPrice: "189.99",
    offerPrice: "94.99",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 50% de descuento, a solo 94.99 MXN, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-mx-50",
  },
  {
    id: "mx-40",
    country: "México",
    iso: "MX",
    percent: 40,
    regularPrice: "189.99",
    offerPrice: "113.99",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 40% de descuento, a solo 113.99 MXN, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-mx-40",
  },
  {
    id: "pe-50",
    country: "Perú",
    iso: "PE",
    percent: 50,
    regularPrice: "34.99",
    offerPrice: "17.49",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 50% de descuento, a solo 17.49 PEN, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-pe-50",
  },
  {
    id: "pe-40",
    country: "Perú",
    iso: "PE",
    percent: 40,
    regularPrice: "34.99",
    offerPrice: "20.99",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 40% de descuento, a solo 20.99 PEN, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-pe-40",
  },
  {
    id: "ar-50",
    country: "Argentina",
    iso: "AR",
    percent: 50,
    regularPrice: "15.800",
    offerPrice: "7.900",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 50% de descuento, a solo 7.900 ARS, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-ar-50",
  },
  {
    id: "ar-40",
    country: "Argentina",
    iso: "AR",
    percent: 40,
    regularPrice: "15.800",
    offerPrice: "9.480",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 40% de descuento, a solo 9.480 ARS, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-ar-40",
  },
  {
    id: "cl-50",
    country: "Chile",
    iso: "CL",
    percent: 50,
    regularPrice: "10.299",
    offerPrice: "5.149",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 50% de descuento, a solo 5.149 CLP, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-cl-50",
  },
  {
    id: "cl-40",
    country: "Chile",
    iso: "CL",
    percent: 40,
    regularPrice: "10.299",
    offerPrice: "6.179",
    offer: "Libro de Actividades Bíblicas Adarga + App + Regalo",
    // Lleva precio y moneda para no chocar con el disparador de otros países.
    trigger:
      "Adquiere el libro de actividades bíblicas con un 40% de descuento, a solo 6.179 CLP, haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/actividades-biblicas-cl-40",
  },
];

/**
 * Texto de "Oferta del descuento" para pegar en WhatsApp. El precio
 * regular va entre virgulillas (~35.000~) para que WhatsApp lo tache.
 */
export function offerMessage(n: DiscountNote): string {
  return `¿Lo podrías adquirir ahora, si te lo doy con un ${n.percent}% de descuento?\n~${n.regularPrice}~ ${n.offerPrice}`;
}
