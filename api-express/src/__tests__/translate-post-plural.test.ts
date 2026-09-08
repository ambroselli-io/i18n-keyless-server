import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

// Mistral is mocked: the stub answers an ICU message per language when asked for a format,
// a plain "<LANG>:<text>" otherwise — and records what it was asked for.
const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import translateRouter from '~/controllers/translate';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, auth, findRow } from './helpers/factories';

const app = () => makeApp('/translate', translateRouter);

const post = (key: string, body: Record<string, unknown>) =>
  request(app()).post('/translate/').set(auth(key)).send(body);

const PLURAL: Record<string, string> = {
  fr: '{count, plural, one {{count} article} many {{count} articles} other {{count} articles}}',
  en: '{count, plural, one {{count} item} other {{count} items}}',
  ru: '{count, plural, one {{count} товар} few {{count} товара} many {{count} товаров} other {{count} товара}}',
};
const ORDINAL: Record<string, string> = {
  fr: '{count, selectordinal, one {Vous êtes {count}er} other {Vous êtes {count}e}}',
  en: '{count, selectordinal, one {You are {count}st} two {You are {count}nd} few {You are {count}rd} other {You are {count}th}}',
};
const gender = (values: string[]) => (lang: string) =>
  `{gender, select, ${values.map((v) => `${v} {${lang}:${v}}`).join(' ')} other {${lang}:other}}`;

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key, format }) =>
    Object.fromEntries(
      targetLanguages.map((lang: string) => {
        if (!format) return [lang, `${lang.toUpperCase()}:${key}`];
        if (format.select?.gender) return [lang, gender(format.select.gender)(lang)];
        return [lang, format.plural === 'ordinal' ? ORDINAL[lang] : PLURAL[lang]];
      }),
    ),
  );
});

describe('POST /translate — plural', () => {
  it('asks the model for every language, the primary one included, with the format', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: '{count} articles',
      languages: ['fr', 'en', 'ru'],
      primaryLanguage: 'fr',
      plural: 'cardinal',
    });
    expect(res.status).toBe(200);
    expect(translateWithAI).toHaveBeenCalledTimes(1);
    const call = translateWithAI.mock.calls[0][0];
    expect(call.targetLanguages).toEqual(['fr', 'en', 'ru']);
    expect(call.format).toEqual({ plural: 'cardinal' });
    expect(call.sourceLanguage).toBe('fr');
    // the row: the key stays the plain source text, every cell is an ICU message
    expect(res.body.data.translation.source_text).toBe('{count} articles');
    expect(res.body.data.translation.fr).toBe(PLURAL.fr);
    expect(res.body.data.translation.en).toBe(PLURAL.en);
    expect(res.body.data.translation.ru).toBe(PLURAL.ru);
  });

  it('is idempotent: a second call with the same format asks the model nothing', async () => {
    const key = await createApiKey();
    const body = {
      key: '{count} articles',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      plural: 'cardinal',
    };
    await post(key.key, body);
    translateWithAI.mockClear();
    const res = await post(key.key, body);
    expect(res.status).toBe(200);
    expect(translateWithAI).not.toHaveBeenCalled();
    expect(res.body.data.translation.fr).toBe(PLURAL.fr);
  });

  it('upgrades a plain row when the key is first rendered with a count', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: '{count} articles', en: '{count} items', ru: '{count} товаров' });
    const res = await post(key.key, {
      key: '{count} articles',
      languages: ['fr', 'en', 'ru'],
      primaryLanguage: 'fr',
      plural: 'cardinal',
    });
    expect(res.status).toBe(200);
    // every cell was plain text: all of them, the primary one too, are regenerated as ICU
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['fr', 'en', 'ru']);
    expect(translateWithAI.mock.calls[0][0].format).toEqual({ plural: 'cardinal' });
    const row = await findRow({ api_key: key.key, source_text: '{count} articles' });
    expect(row?.t_fr).toBe(PLURAL.fr);
    expect(row?.t_ru).toBe(PLURAL.ru);
    expect(row?.source_text).toBe('{count} articles');
  });

  it('keeps the forms for a caller that does not send the format (an older SDK, the MCP tool)', async () => {
    const key = await createApiKey();
    await post(key.key, {
      key: '{count} articles',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      plural: 'cardinal',
    });
    translateWithAI.mockClear();
    // a plain request for the same key now wants Russian too: the spec is read from the row
    const res = await post(key.key, {
      key: '{count} articles',
      languages: ['fr', 'en', 'ru'],
      primaryLanguage: 'fr',
    });
    expect(res.status).toBe(200);
    expect(translateWithAI).toHaveBeenCalledTimes(1);
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['ru']);
    expect(translateWithAI.mock.calls[0][0].format).toEqual({ plural: 'cardinal' });
    expect(res.body.data.translation.ru).toBe(PLURAL.ru);
    expect(res.body.data.translation.fr).toBe(PLURAL.fr);
  });

  it('ordinal is its own kind: a cardinal row asked as ordinal is regenerated', async () => {
    const key = await createApiKey();
    await post(key.key, {
      key: 'Vous êtes {count}e',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      plural: 'cardinal',
    });
    translateWithAI.mockClear();
    const res = await post(key.key, {
      key: 'Vous êtes {count}e',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      plural: 'ordinal',
    });
    expect(res.status).toBe(200);
    expect(translateWithAI.mock.calls[0][0].format).toEqual({ plural: 'ordinal' });
    expect(res.body.data.translation.en).toBe(ORDINAL.en);
  });

  it('a forceTemporary override wins over the model for its language', async () => {
    const key = await createApiKey();
    const mine = '{count, plural, one {Un article} many {{count} articles} other {{count} articles}}';
    const res = await post(key.key, {
      key: '{count} articles',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      plural: 'cardinal',
      forceTemporary: { fr: mine },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.translation.fr).toBe(mine);
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['en']);
  });

  it('400s on an unknown plural kind', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'x',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      plural: 'dual',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid request body');
  });
});

describe('POST /translate — select', () => {
  it('writes one variant per value plus other, and extends the row on a new value', async () => {
    const key = await createApiKey();
    const first = await post(key.key, {
      key: 'Il est connecté',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      select: { gender: 'female' },
    });
    expect(first.status).toBe(200);
    expect(translateWithAI.mock.calls[0][0].format).toEqual({ select: { gender: ['female'] } });
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['fr', 'en']);
    expect(first.body.data.translation.fr).toBe('{gender, select, female {fr:female} other {fr:other}}');

    translateWithAI.mockClear();
    // a value the row already names: nothing to do
    const again = await post(key.key, {
      key: 'Il est connecté',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      select: { gender: 'female' },
    });
    expect(again.status).toBe(200);
    expect(translateWithAI).not.toHaveBeenCalled();

    // a new value: every cell is rewritten with the union of the values
    const second = await post(key.key, {
      key: 'Il est connecté',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      select: { gender: 'male' },
    });
    expect(second.status).toBe(200);
    expect(translateWithAI).toHaveBeenCalledTimes(1);
    expect(translateWithAI.mock.calls[0][0].format).toEqual({ select: { gender: ['female', 'male'] } });
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['fr', 'en']);
    expect(second.body.data.translation.en).toBe(
      '{gender, select, female {en:female} male {en:male} other {en:other}}',
    );
  });

  it('400s on a select the ICU grammar cannot hold', async () => {
    const key = await createApiKey();
    const base = { key: 'x', languages: ['fr', 'en'], primaryLanguage: 'fr' };
    expect((await post(key.key, { ...base, select: { count: 'a' } })).status).toBe(400);
    expect((await post(key.key, { ...base, select: { gender: 'she/her' } })).status).toBe(400);
    expect((await post(key.key, { ...base, select: { gender: 'other' } })).status).toBe(400);
    expect((await post(key.key, { ...base, select: { a: 'x', b: 'y', c: 'z' } })).status).toBe(400);
    const res = await post(key.key, { ...base, select: { 'bad name': 'x' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not a valid variable name/);
  });

  it('an empty select is the regular flow', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Bonjour',
      languages: ['fr', 'en'],
      primaryLanguage: 'fr',
      select: {},
    });
    expect(res.status).toBe(200);
    expect(translateWithAI.mock.calls[0][0].format).toBeUndefined();
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['en']);
    expect(res.body.data.translation.en).toBe('EN:Bonjour');
  });
});
