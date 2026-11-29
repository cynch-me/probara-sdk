import { describe, expect, it } from 'vitest';
import { feedbackStrings } from './feedback-i18n.js';

const en = feedbackStrings('en');
const es = feedbackStrings('es');

describe('the feedback widget copy', () => {
  it('has every string in English and Spanish, translated', () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(es[key], key).not.toBe('');
      if (key !== 'brand') expect(es[key], key).not.toBe(en[key]);
    }
  });

  it('stays neutral for visitors: no browser names, no counts, no technical words', () => {
    const keys = Object.keys(en) as (keyof typeof en)[];
    const texts = keys.flatMap((key) => [en[key], es[key]]);
    for (const text of texts) {
      expect(text).not.toMatch(/chrome|edge|firefox|safari|opera|brave/i);
      expect(text).not.toMatch(/\d/);
      expect(text).not.toMatch(/error|exception|stack|console|request|errores|excepci/i);
    }
  });

  it('picks Spanish for es locales and English otherwise', () => {
    expect(feedbackStrings('es').send).toBe('Enviar');
    expect(feedbackStrings('en').send).toBe('Send');
  });
});
