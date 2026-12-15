/**
 * Ofertas de POSTVENTA (menú lateral "Postventa", debajo de Notas, y
 * botón 🎁 del encabezado del chat): productos para ofrecer rápido a
 * quien acaba de comprar.
 *
 * Cada oferta tiene su enlace de pago (con entrega automática del libro)
 * y 4 automatizaciones en el CRM, igual que los descuentos:
 *   1. "Pregunta": se dispara con la línea de precios de `offerText`
 *      ("~798~ 399") y envía los botones Sí / No.
 *   2. "BOTÓN SÍ": envía `trigger`.
 *   3. "Ir a Comprar": se dispara con `trigger` y envía el botón a `link`.
 *   4. "BOTÓN NO": respuesta amable.
 *
 * IMPORTANTE: si cambias `offerText` o `trigger`, cambia también la
 * palabra clave de su automatización. Nunca uses la palabra "botón" en
 * estos textos: activa la automatización general de pago en dólares.
 */
export interface PostsaleOffer {
  id: string;
  /** Nombre del libro. */
  product: string;
  /** Subtítulo corto del libro. */
  subtitle: string;
  country: string;
  /** Código ISO de 2 letras, para la bandera y el filtro por país. */
  iso: string;
  /** Precio regular, como se muestra (tachado). */
  regularPrice: string;
  /** Precio especial para clientes, como se muestra. */
  offerPrice: string;
  /** Moneda, como se muestra (p. ej. "DOP"). */
  currency: string;
  /** Mensaje de la oferta (dispara la pregunta con botones Sí/No). */
  offerText: string;
  /** Texto que dispara el botón "Ir a Comprar". */
  trigger: string;
  /** Enlace de pago de la oferta. */
  link: string;
}

export const POSTSALE_OFFERS: PostsaleOffer[] = [
  {
    id: "dulces-suenos-rd",
    product: "Dulces Sueños con Jesús",
    subtitle: "365 oraciones infantiles",
    country: "República Dominicana",
    iso: "DO",
    regularPrice: "798",
    offerPrice: "399",
    currency: "DOP",
    // Automatización "RD · POSTVENTA DULCES SUEÑOS - Pregunta" (palabra clave "~798~ 399").
    offerText:
      "🎁 Como ya eres parte de la familia Adarga, tengo una oferta especial para ti: *Dulces Sueños con Jesús* 🙏 365 oraciones infantiles para orar cada noche con los niños.\n~798~ 399 pesos",
    // Automatización "RD · POSTVENTA DULCES SUEÑOS - Ir a Comprar".
    trigger:
      "Adquiere Dulces Sueños con Jesús a solo 399 pesos dominicanos haciendo clic aquí abajo 👇",
    link: "https://pagos.adarga.sbs/pay/dulces-suenos-rd-postventa",
  },
];
