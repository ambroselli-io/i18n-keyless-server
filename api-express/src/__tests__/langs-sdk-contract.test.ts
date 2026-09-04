import { describe, expect, it } from 'vitest';
import { AVAILABLE_LANGS } from 'i18n-keyless-core';
import { V2_LANGS, V3_LANGS, isWireLang, toV3, toWire } from '~/utils/langs.ts';

/**
 * The server and the SDK have to agree on the language list, and the documentation is
 * written against the SDK's copy of it. This file is the link in that chain: `langs.ts`
 * declares the columns the database has, `AVAILABLE_LANGS` declares what the SDK will send,
 * and the documentation suite in `docs/` asserts the prose against `AVAILABLE_LANGS`.
 *
 * `_CoreLangsTravelOnTheWire` in `langs.ts` already fails the build if core ships a code
 * with no column. It cannot catch the other direction — a column the SDK has never heard
 * of, which would be a language nobody can ask for — so that is checked here.
 */
describe('language list, server against SDK', () => {
  it('stores exactly the languages the SDK offers', () => {
    expect([...V3_LANGS].sort()).toEqual([...AVAILABLE_LANGS].sort());
  });

  it('keeps them in the same order, so a diff on either side is readable', () => {
    expect([...V3_LANGS]).toEqual([...AVAILABLE_LANGS]);
  });

  it('accepts every code the SDK can send', () => {
    const rejected = AVAILABLE_LANGS.filter((lang) => !isWireLang(lang));
    expect(rejected).toEqual([]);
  });

  it('answers a v2 client only in codes v2 understands', () => {
    // A v2 SDK silently drops a code it does not recognise, so anything outside this list
    // would lose a language with no error on either side.
    const unknownToV2 = V2_LANGS.filter((lang) => !isWireLang(lang));
    expect(unknownToV2).toEqual([]);
  });

  it('round-trips the two renamed codes through both dialects', () => {
    expect(toV3('cn')).toBe('zh-Hans');
    expect(toV3('cz')).toBe('cs');
    expect(toWire('zh-Hans', 'v2')).toBe('cn');
    expect(toWire('cs', 'v2')).toBe('cz');
    expect(toWire('zh-Hans', 'v3')).toBe('zh-Hans');
  });

  it('the v2 list is frozen — it describes SDKs already shipped', () => {
    // v2 is history: it cannot gain a language. Changing this number means a released SDK
    // was handed a code it will drop.
    expect(V2_LANGS).toHaveLength(19);
  });
});
