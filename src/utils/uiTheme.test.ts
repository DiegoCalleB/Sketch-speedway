import { describe, expect, it } from 'vitest';
import { PRIMARY_CTA_CLASS } from './uiTheme';

describe('PRIMARY_CTA_CLASS — identidad única del CTA principal', () => {
  it('es un único gradiente horizontal ámbar → esmeralda', () => {
    expect(PRIMARY_CTA_CLASS.match(/bg-gradient-to-r/g)).toHaveLength(1);
    expect(PRIMARY_CTA_CLASS).toContain('from-amber-400');
    expect(PRIMARY_CTA_CLASS).toContain('to-emerald-400');
  });

  it('lleva su hover coordinado y texto slate-950 legible sobre el gradiente', () => {
    expect(PRIMARY_CTA_CLASS).toContain('hover:from-amber-300');
    expect(PRIMARY_CTA_CLASS).toContain('hover:to-emerald-300');
    expect(PRIMARY_CTA_CLASS).toContain('text-slate-950');
  });

  it('no mezcla otros acentos (nada de rosa, cian ni teal en el principal)', () => {
    expect(PRIMARY_CTA_CLASS).not.toMatch(/rose|cyan|teal|blue|red/);
  });
});
