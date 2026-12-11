import { describe, it, expect } from 'vitest';
import {
  findIcuBlock,
  icuBlocksOf,
  isIcuMessage,
  pluralCategoriesFor,
  specFromRequest,
  specFromMessage,
  mergeSpecs,
  specError,
  messageSatisfies,
  validateIcuMessage,
  repairIcuMessage,
  pluralSamplesFor,
  describePluralCategories,
} from '~/utils/icu-message';

const RU =
  '{count, plural, one {{count} товар} few {{count} товара} many {{count} товаров} other {{count} товара}}';
const FR = '{count, plural, one {{count} article} many {{count} articles} other {{count} articles}}';
const EN_ORDINAL =
  'You are {count, selectordinal, one {{count}st} two {{count}nd} few {{count}rd} other {{count}th}}';
const GENDER = '{gender, select, male {Il est connecté} female {Elle est connectée} other {Connecté}}';

// The parser must agree with the SDK's (i18n-keyless-core/message-format.ts): same cases.
describe('the parser', () => {
  it('parses a block and skips a plain placeholder', () => {
    expect(findIcuBlock(FR)).toMatchObject({ variable: 'count', kind: 'plural', start: 0, end: FR.length });
    expect(findIcuBlock('Hello {name}, {n, select, a {A} other {B}}')?.variable).toBe('n');
    expect(findIcuBlock('Bonjour {name}')).toBeNull();
    expect(findIcuBlock('{count, number}')).toBeNull();
    expect(findIcuBlock('{count, plural, one {x}')).toBeNull();
  });

  it('lists nested blocks', () => {
    const nested =
      '{gender, select, female {{count, plural, one {a} other {b}}} other {{count, plural, one {a} other {b}}}}';
    expect(icuBlocksOf(nested).map((b) => `${b.variable}:${b.kind}`)).toEqual([
      'gender:select',
      'count:plural',
      'count:plural',
    ]);
    expect(isIcuMessage(RU)).toBe(true);
    expect(isIcuMessage('{count} articles')).toBe(false);
    expect(isIcuMessage(null)).toBe(false);
  });

  it('knows the CLDR categories', () => {
    expect(pluralCategoriesFor('ru', 'cardinal')).toEqual(['few', 'many', 'one', 'other']);
    expect(pluralCategoriesFor('fr', 'cardinal')).toEqual(['many', 'one', 'other']);
    expect(pluralCategoriesFor('ar', 'cardinal')).toEqual(['few', 'many', 'one', 'other', 'two', 'zero']);
    expect(pluralCategoriesFor('ja', 'cardinal')).toEqual(['other']);
    expect(pluralCategoriesFor('en', 'ordinal')).toEqual(['few', 'one', 'other', 'two']);
    expect(pluralCategoriesFor('zh-Hans', 'cardinal')).toEqual(['other']);
  });
});

describe('specs', () => {
  it('reads a spec from a request, from a message, and merges them', () => {
    expect(specFromRequest(undefined, undefined)).toBeUndefined();
    expect(specFromRequest('cardinal', undefined)).toEqual({ plural: 'cardinal' });
    expect(specFromRequest(undefined, { gender: 'female' })).toEqual({ select: { gender: ['female'] } });
    expect(specFromRequest(undefined, { gender: '' })).toBeUndefined();

    expect(specFromMessage('Bonjour')).toBeUndefined();
    expect(specFromMessage(RU)).toEqual({ plural: 'cardinal' });
    expect(specFromMessage(EN_ORDINAL)).toEqual({ plural: 'ordinal' });
    expect(specFromMessage(GENDER)).toEqual({ select: { gender: ['male', 'female'] } });

    expect(mergeSpecs(specFromMessage(GENDER), specFromRequest(undefined, { gender: 'nonbinary' }))).toEqual({
      select: { gender: ['male', 'female', 'nonbinary'] },
    });
    expect(mergeSpecs(specFromMessage(GENDER), specFromRequest('cardinal', undefined))).toEqual({
      plural: 'cardinal',
      select: { gender: ['male', 'female'] },
    });
    expect(mergeSpecs(undefined, undefined)).toBeUndefined();
    expect(mergeSpecs({ plural: 'cardinal' }, undefined)).toEqual({ plural: 'cardinal' });
  });

  it('rejects a select a client must not send', () => {
    expect(specError({ select: { gender: ['female'] } })).toBeNull();
    expect(specError({ select: { count: ['a'] } })).toMatch(/reserved/);
    expect(specError({ select: { 'bad name': ['a'] } })).toMatch(/not a valid variable/);
    expect(specError({ select: { gender: ['she/her'] } })).toMatch(/not a valid value/);
    expect(specError({ select: { gender: ['other'] } })).toMatch(/reserved/);
    expect(specError({ select: { a: ['x'], b: ['y'], c: ['z'] } })).toMatch(/at most 2/);
    expect(specError({ select: { a: Array.from({ length: 11 }, (_, i) => `v${i}`) } })).toMatch(/at most 10/);
  });
});

describe('messageSatisfies', () => {
  it('is the lenient shape check a stored cell must pass', () => {
    expect(messageSatisfies('{count} articles', { plural: 'cardinal' })).toBe(false);
    expect(messageSatisfies(RU, { plural: 'cardinal' })).toBe(true);
    expect(messageSatisfies(RU, { plural: 'ordinal' })).toBe(false);
    // a hand-typed override with two categories still satisfies (the strict rule is for the model)
    expect(messageSatisfies('{count, plural, one {a} other {b}}', { plural: 'cardinal' })).toBe(true);
    expect(messageSatisfies(GENDER, { select: { gender: ['female'] } })).toBe(true);
    expect(messageSatisfies(GENDER, { select: { gender: ['nonbinary'] } })).toBe(false);
    expect(messageSatisfies('{gender, select, female {a}}', { select: { gender: ['female'] } })).toBe(false); // no other
    expect(messageSatisfies(null, { plural: 'cardinal' })).toBe(false);
  });
});

describe('validateIcuMessage', () => {
  it('accepts a message with exactly the categories of the language', () => {
    expect(validateIcuMessage(RU, 'ru', { plural: 'cardinal' })).toBeNull();
    expect(validateIcuMessage(FR, 'fr', { plural: 'cardinal' })).toBeNull();
    expect(validateIcuMessage(EN_ORDINAL, 'en', { plural: 'ordinal' })).toBeNull();
    expect(validateIcuMessage(GENDER, 'fr', { select: { gender: ['male', 'female'] } })).toBeNull();
    expect(validateIcuMessage('{count, plural, other {{count}件}}', 'ja', { plural: 'cardinal' })).toBeNull();
    // an exact =0 is an allowed extra
    expect(
      validateIcuMessage('{count, plural, =0 {none} one {a} many {b} other {c}}', 'fr', {
        plural: 'cardinal',
      }),
    ).toBeNull();
  });

  it('names what is wrong, for the retry prompt', () => {
    expect(validateIcuMessage('{count} товаров', 'ru', { plural: 'cardinal' })).toMatch(
      /missing the \{count, plural/,
    );
    expect(validateIcuMessage('{count, plural, one {a} other {b}}', 'ru', { plural: 'cardinal' })).toMatch(
      /must be exactly: few, many, one, other \(got: one, other\)/,
    );
    expect(validateIcuMessage(RU, 'ru', { plural: 'ordinal' })).toMatch(/must be "selectordinal"/);
    expect(
      validateIcuMessage('{count, plural, one {# a} other {# b}}', 'en', { plural: 'cardinal' }),
    ).toMatch(/never #/);
    expect(validateIcuMessage(GENDER, 'fr', { select: { gender: ['male', 'female', 'nonbinary'] } })).toMatch(
      /must be exactly: female, male, nonbinary, other/,
    );
    expect(
      validateIcuMessage('{gender, select, male {a} female {b}}', 'fr', {
        select: { gender: ['male', 'female'] },
      }),
    ).toMatch(/exactly: female, male, other/);
    expect(validateIcuMessage(RU, 'ru', { select: { gender: ['male'] } })).toMatch(
      /unexpected block on "count"/,
    );
    expect(validateIcuMessage('', 'ru', { plural: 'cardinal' })).toMatch(/empty/);
  });
});

describe('the singular written in other (the "7 jour" bug)', () => {
  // Stored on a real instance: the model read French `many` as "the plural".
  const reversed = '{count, plural, one {un jour} many {{count} jours} other {{count} jour}}';

  it('gives the model the numbers of each category, not the names alone', () => {
    const fr = pluralSamplesFor('fr', 'cardinal');
    expect(fr.other).toEqual([2, 3, 4, 5, 6]);
    expect(fr.many).toEqual([1000000, 2000000, 10000000]);
    expect(fr.one).toEqual([0, 1]);
    expect(describePluralCategories('fr', 'cardinal')).toBe(
      'many (1000000, 2000000, 10000000), one (0, 1), other (2, 3, 4, 5, 6)',
    );
    // Russian `other` is reached by decimals only
    expect(pluralSamplesFor('ru', 'cardinal').other).toEqual([0.5, 1.5, 2.5]);
    expect(describePluralCategories('en', 'ordinal')).toBe(
      'few (3, 23, 33, 43, 53), one (1, 21, 31, 41, 51), other (0, 4, 5, 6, 7), two (2, 22, 32, 42, 52)',
    );
  });

  it('rejects other written as the singular where many only covers millions', () => {
    for (const [lang, text] of [
      ['fr', reversed],
      ['fr-CA', reversed],
      ['es', '{count, plural, one {un día} many {{count} días} other {{count} día}}'],
      ['it', '{count, plural, one {un giorno} many {{count} giorni} other {{count} giorno}}'],
      ['pt', '{count, plural, one {um dia} many {{count} dias} other {{count} dia}}'],
      ['fr', 'Il y a {count, plural, one {{count} jour} many {{count} jours} other {{count} jour}} !'],
    ]) {
      expect(validateIcuMessage(text, lang, { plural: 'cardinal' })).toMatch(
        /"other" covers the ordinary plural \(2, 3, 4, \.\.\.\).*"many" only covers round millions/,
      );
    }
    // the repair does not turn it into a valid cell
    expect(repairIcuMessage(reversed, 'fr', { plural: 'cardinal' })).toBeNull();
  });

  it('accepts the right forms', () => {
    for (const [lang, text] of [
      ['fr', '{count, plural, one {un jour} many {{count} de jours} other {{count} jours}}'],
      ['fr', '{count, plural, one {{count} jour} many {{count} jours} other {{count} jours}}'],
      ['es', '{count, plural, one {un día} many {{count} de días} other {{count} días}}'],
      ['it', '{count, plural, one {un giorno} many {{count} di giorni} other {{count} giorni}}'],
      ['pt', '{count, plural, one {um dia} many {{count} dias} other {{count} dias}}'],
      ['fr', '{count, plural, one {{count} mois} many {{count} mois} other {{count} mois}}'],
      ['en', '{count, plural, one {one day} other {{count} days}}'],
    ]) {
      expect(validateIcuMessage(text, lang, { plural: 'cardinal' })).toBeNull();
    }
  });
});

describe('repairIcuMessage', () => {
  it('fills a missing category from other, and only that', () => {
    const twoForms = 'Vous avez {count, plural, one {{count} article} other {{count} articles}} !';
    const repaired = repairIcuMessage(twoForms, 'fr', { plural: 'cardinal' });
    expect(repaired).toBe(
      'Vous avez {count, plural, one {{count} article} other {{count} articles} many {{count} articles}} !',
    );
    expect(validateIcuMessage(repaired!, 'fr', { plural: 'cardinal' })).toBeNull();
    // an extra (wrong) category is not something to guess about
    expect(
      repairIcuMessage('{count, plural, one {a} two {b} other {c}}', 'fr', { plural: 'cardinal' }),
    ).toBeNull();
    // nothing to repair without other, or without a plural at all
    expect(repairIcuMessage('{count, plural, one {a}}', 'fr', { plural: 'cardinal' })).toBeNull();
    expect(repairIcuMessage(GENDER, 'fr', { select: { gender: ['male'] } })).toBeNull();
  });

  // Mistral answered this way for about half the plural calls in a live run, the corrective
  // call included: valid ICU, but the SDK fills {count}, so the validator rejects it.
  it('turns # into {count} inside a count block', () => {
    const live = '{count, plural, one {# item in your cart} other {# items in your cart}}';
    expect(repairIcuMessage(live, 'en', { plural: 'cardinal' })).toBe(
      '{count, plural, one {{count} item in your cart} other {{count} items in your cart}}',
    );
    // with a missing category to fill as well
    expect(
      repairIcuMessage('{count, plural, one {# article} other {# articles}}', 'fr', { plural: 'cardinal' }),
    ).toBe('{count, plural, one {{count} article} other {{count} articles} many {{count} articles}}');
    // a plural nested in a select, and a select nested in a plural
    const spec = { plural: 'cardinal' as const, select: { gender: ['male'] } };
    expect(
      repairIcuMessage(
        '{gender, select, male {{count, plural, one {# ami} other {# amis}}} other {{count, plural, one {# personne} other {# personnes}}}}',
        'en',
        spec,
      ),
    ).toBe(
      '{gender, select, male {{count, plural, one {{count} ami} other {{count} amis}}} other {{count, plural, one {{count} personne} other {{count} personnes}}}}',
    );
    expect(
      repairIcuMessage(
        '{count, plural, one {{gender, select, male {# ami} other {# amie}}} other {{gender, select, male {# amis} other {# amies}}}}',
        'en',
        spec,
      ),
    ).toBe(
      '{count, plural, one {{gender, select, male {{count} ami} other {{count} amie}}} other {{gender, select, male {{count} amis} other {{count} amies}}}}',
    );
    // a # outside any count block is text, and stays
    expect(
      repairIcuMessage('Rank #1: {count, plural, one {# item} other {# items}}', 'en', {
        plural: 'cardinal',
      }),
    ).toBe('Rank #1: {count, plural, one {{count} item} other {{count} items}}');
  });
});
