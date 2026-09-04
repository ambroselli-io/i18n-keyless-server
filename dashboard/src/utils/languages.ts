// Type-only: the codes the API stores, which is the authority on the list.
import type { V3Lang as Lang } from '~/utils/langs';

export interface LanguageInfo {
  code: Lang;
  /** English name, for the dashboard, where the reader is the developer. */
  name: string;
  /** Endonym, for the public switcher, where the reader is looking for their own language. */
  native: string;
  flag: string;
}

/**
 * The 48 languages the product ships, in the order they are listed to the user.
 *
 * The authority for the codes is `AVAILABLE_LANGS` in `i18n-keyless-core`, mirrored by
 * `api-express/src/utils/langs.ts:V3_LANGS`. The `Lang` type above fails the build if this
 * list and the SDK ever disagree.
 *
 * A flag is a country, not a language, so a few are a judgement call: Catalan flies Andorra,
 * the only state where it is the sole official language, and the languages of India share
 * one flag.
 */
export const languages: LanguageInfo[] = [
  { code: 'ar', name: 'Arabic', native: 'العربية', flag: '🇸🇦' },
  { code: 'bn', name: 'Bangla', native: 'বাংলা', flag: '🇧🇩' },
  { code: 'ca', name: 'Catalan', native: 'Català', flag: '🇦🇩' },
  { code: 'zh-Hans', name: 'Chinese (Simplified)', native: '简体中文', flag: '🇨🇳' },
  { code: 'zh-Hant', name: 'Chinese (Traditional)', native: '繁體中文', flag: '🇹🇼' },
  { code: 'hr', name: 'Croatian', native: 'Hrvatski', flag: '🇭🇷' },
  { code: 'cs', name: 'Czech', native: 'Čeština', flag: '🇨🇿' },
  { code: 'da', name: 'Danish', native: 'Dansk', flag: '🇩🇰' },
  { code: 'nl', name: 'Dutch', native: 'Nederlands', flag: '🇳🇱' },
  { code: 'en', name: 'English', native: 'English', flag: '🇺🇸' },
  { code: 'en-GB', name: 'English (U.K.)', native: 'English (UK)', flag: '🇬🇧' },
  { code: 'fi', name: 'Finnish', native: 'Suomi', flag: '🇫🇮' },
  { code: 'fr', name: 'French', native: 'Français', flag: '🇫🇷' },
  { code: 'fr-CA', name: 'French (Canada)', native: 'Français (Canada)', flag: '🇨🇦' },
  { code: 'de', name: 'German', native: 'Deutsch', flag: '🇩🇪' },
  { code: 'el', name: 'Greek', native: 'Ελληνικά', flag: '🇬🇷' },
  { code: 'gu', name: 'Gujarati', native: 'ગુજરાતી', flag: '🇮🇳' },
  { code: 'he', name: 'Hebrew', native: 'עברית', flag: '🇮🇱' },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी', flag: '🇮🇳' },
  { code: 'hu', name: 'Hungarian', native: 'Magyar', flag: '🇭🇺' },
  { code: 'id', name: 'Indonesian', native: 'Bahasa Indonesia', flag: '🇮🇩' },
  { code: 'it', name: 'Italian', native: 'Italiano', flag: '🇮🇹' },
  { code: 'ja', name: 'Japanese', native: '日本語', flag: '🇯🇵' },
  { code: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ', flag: '🇮🇳' },
  { code: 'ko', name: 'Korean', native: '한국어', flag: '🇰🇷' },
  { code: 'ms', name: 'Malay', native: 'Bahasa Melayu', flag: '🇲🇾' },
  { code: 'ml', name: 'Malayalam', native: 'മലയാളം', flag: '🇮🇳' },
  { code: 'mr', name: 'Marathi', native: 'मराठी', flag: '🇮🇳' },
  { code: 'no', name: 'Norwegian', native: 'Norsk', flag: '🇳🇴' },
  { code: 'or', name: 'Odia', native: 'ଓଡ଼ିଆ', flag: '🇮🇳' },
  { code: 'pl', name: 'Polish', native: 'Polski', flag: '🇵🇱' },
  { code: 'pt', name: 'Portuguese', native: 'Português', flag: '🇵🇹' },
  { code: 'pt-BR', name: 'Portuguese (Brazil)', native: 'Português (Brasil)', flag: '🇧🇷' },
  { code: 'pa', name: 'Punjabi', native: 'ਪੰਜਾਬੀ', flag: '🇮🇳' },
  { code: 'ro', name: 'Romanian', native: 'Română', flag: '🇷🇴' },
  { code: 'ru', name: 'Russian', native: 'Русский', flag: '🇷🇺' },
  { code: 'sk', name: 'Slovak', native: 'Slovenčina', flag: '🇸🇰' },
  { code: 'sl', name: 'Slovenian', native: 'Slovenščina', flag: '🇸🇮' },
  { code: 'es', name: 'Spanish', native: 'Español', flag: '🇪🇸' },
  { code: 'es-MX', name: 'Spanish (Latin America)', native: 'Español (Latinoamérica)', flag: '🇲🇽' },
  { code: 'sv', name: 'Swedish', native: 'Svenska', flag: '🇸🇪' },
  { code: 'ta', name: 'Tamil', native: 'தமிழ்', flag: '🇮🇳' },
  { code: 'te', name: 'Telugu', native: 'తెలుగు', flag: '🇮🇳' },
  { code: 'th', name: 'Thai', native: 'ไทย', flag: '🇹🇭' },
  { code: 'tr', name: 'Turkish', native: 'Türkçe', flag: '🇹🇷' },
  { code: 'uk', name: 'Ukrainian', native: 'Українська', flag: '🇺🇦' },
  { code: 'ur', name: 'Urdu', native: 'اردو', flag: '🇵🇰' },
  { code: 'vi', name: 'Vietnamese', native: 'Tiếng Việt', flag: '🇻🇳' },
];

/** Every code, for an SDK config that ships the whole catalogue. */
export const languageCodes: Lang[] = languages.map((language) => language.code);

/** Code and English name, the pair the dashboard lists. */
export const languageNames: Array<[string, string]> = languages.map(({ code, name }) => [code, name]);

const byCode = Object.fromEntries(languages.map((language) => [language.code, language]));

/** The English name of a code, or the code itself when it is not one of the 48. */
export function languageName(code: string): string {
  return byCode[code]?.name || code;
}
