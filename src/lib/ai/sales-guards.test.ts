import { describe, expect, it } from 'vitest'
import { classifyShortAnswer, pickButton } from './sales-guards'

describe('classifyShortAnswer', () => {
  it('reads typed yes answers', () => {
    for (const t of ['Ok', 'ok', 'Okey!', 'Sí', 'si', 'Sí, por favor', 'Claro que sí', 'Dale', 'Me interesa', '👍', 'Si quiero verlo']) {
      expect(classifyShortAnswer(t)).toBe('yes')
    }
  })
  it('reads typed no answers', () => {
    for (const t of ['No', 'no gracias', 'No, gracias.', 'Ahora no']) expect(classifyShortAnswer(t)).toBe('no')
  })
  it('ignores real questions and long messages', () => {
    for (const t of ['¿Cuánto cuesta?', 'Para mis sobrinos', 'ok pero cuanto cuesta el libro en pesos argentinos', 'Hola']) {
      expect(classifyShortAnswer(t)).toBeNull()
    }
  })
})

describe('pickButton', () => {
  const video = [
    { id: 'ver_videos_no_ar', title: 'No, gracias' },
    { id: 'ver_videos_si_ar', title: 'Sí, envíamelo' },
  ]
  const offer = [
    { id: 'oferta_no_rd', title: 'No, no me interesa' },
    { id: 'oferta_si_rd', title: 'Sí, deseo comprarlo' },
  ]
  it('maps yes/no to the matching button', () => {
    expect(pickButton(video, 'yes')).toBe('ver_videos_si_ar')
    expect(pickButton(video, 'no')).toBe('ver_videos_no_ar')
    expect(pickButton(offer, 'yes')).toBe('oferta_si_rd')
  })
  it('gives up when the buttons are not a yes/no pair', () => {
    const pay = [
      { id: 'pago_tarjeta_rd', title: '💳 Tarjeta' },
      { id: 'pago_wallet_rd', title: '📱 Google/Apple Pay' },
      { id: 'pago_transf_rd', title: '🏦 Transferencia' },
    ]
    expect(pickButton(pay, 'yes')).toBeNull()
  })
})
