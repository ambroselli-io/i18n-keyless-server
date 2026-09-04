import { useCallback, useEffect, useRef, useState } from 'react';
import API from '@app/services/api';
import ProjectError from '@app/components/ProjectError';
import type { ProjectLanguagesResponse } from '@api/src/types/responses';
import { languageName, languageNames } from '@app/utils/languages';

type WireLang = ProjectLanguagesResponse['data']['supportedLanguages'][number];

export interface ProjectLanguages {
  primaryLanguage: WireLang | null;
  supportedLanguages: WireLang[];
  canChangePrimary: boolean;
}

interface LanguagesModalProps {
  apiKey: string;
  show: boolean;
  onClose: () => void;
  /** Called with the saved state, so the screen behind can refresh what depends on it. */
  onSaved?: (languages: ProjectLanguages) => void;
  /** Shown above the form on the onboarding screen, where the modal is the first thing seen. */
  intro?: string;
}

/**
 * Choose the language a project is written in, and the languages it is translated into.
 *
 * The same modal serves the onboarding screen and the translations screen, which is why it
 * fetches its own state instead of taking it as props: `canChangePrimary` is a fact only
 * the API knows. The primary language is the `source_lang` of every stored row and
 * POST /translate 400s a client that disagrees with it, so it is a choice that can be made
 * while the project is empty and never again.
 */
export default function LanguagesModal({ apiKey, show, onClose, onSaved, intro }: LanguagesModalProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Separate from `error`: a failed load has nothing to show a form about, while a failed
  // save must keep the form and the user's choices on screen.
  const [loadFailed, setLoadFailed] = useState(false);
  const [canChangePrimary, setCanChangePrimary] = useState(false);
  const [primary, setPrimary] = useState<string>('');
  const [selected, setSelected] = useState<string[]>([]);
  const modalBodyRef = useRef<HTMLDivElement>(null);

  // Re-read on every open. The stored state changes under the dashboard whenever a client
  // translates something — both the list and whether the primary language is still free —
  // so a draft left over from a cancelled edit must not come back.
  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setLoadFailed(false);
    const response: ProjectLanguagesResponse = await API.get({
      path: '/project/languages',
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    setIsLoading(false);
    if (response.ok) {
      setPrimary(response.data.primaryLanguage || '');
      setSelected(response.data.supportedLanguages);
      setCanChangePrimary(response.data.canChangePrimary);
    } else {
      setError(response.error || 'Failed to load the languages.');
      setLoadFailed(true);
    }
  }, [apiKey]);

  useEffect(() => {
    if (show) load();
  }, [show, load]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (modalBodyRef.current && !modalBodyRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [onClose]);

  if (!show) return null;

  const toggle = (code: string) => {
    setSelected((prev) => (prev.includes(code) ? prev.filter((l) => l !== code) : [...prev, code]));
  };

  const targets = selected.filter((code) => code !== primary);
  const offered = languageNames.filter(([code]) => code !== primary);
  const allSelected = offered.length > 0 && targets.length === offered.length;

  const toggleAll = () => {
    setSelected(allSelected ? [] : offered.map(([code]) => code));
  };

  const handleSave = async () => {
    setIsSaving(true);
    setError(null);
    // Send the list in the display order, and never the primary language among the targets:
    // it is not one of the checkboxes.
    const chosen = new Set(targets);
    const languages = languageNames.map(([code]) => code).filter((code) => chosen.has(code));

    const response: ProjectLanguagesResponse = await API.put({
      path: '/project/languages',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: { primaryLanguage: primary, languages },
    });
    setIsSaving(false);
    if (response.ok) {
      onSaved?.(response.data);
      onClose();
    } else {
      setError(response.error || 'Failed to save the languages.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        ref={modalBodyRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="languages-modal-title"
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-md border bg-white shadow-xl"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 id="languages-modal-title" className="text-xl font-semibold text-gray-700">
            Languages
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close modal">
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {intro && <p className="text-sm text-gray-700">{intro}</p>}

          <ProjectError error={error} />

          {isLoading ? (
            <div className="text-gray-600">Loading languages...</div>
          ) : loadFailed ? null : (
            <>
              <div className="rounded-md bg-gray-50 p-3">
                <label htmlFor="primary-language" className="block text-sm font-medium text-gray-700">
                  Primary language
                </label>
                <select
                  id="primary-language"
                  value={primary}
                  disabled={!canChangePrimary}
                  onChange={(e) => setPrimary(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 shadow-xs focus:border-blue-500 focus:ring-blue-500 disabled:bg-gray-100 disabled:text-gray-500 sm:text-sm"
                >
                  <option value="">Select the language your app is written in</option>
                  {languageNames.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name} ({code})
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-xs text-gray-500">
                  {canChangePrimary
                    ? 'This is the language you write your source strings in. It becomes the key of every translation, so it can only be chosen while the project is empty.'
                    : `Frozen: every translation you already have is written in ${languageName(
                        primary,
                      )}. Changing it now would hide them all.`}
                </p>
              </div>

              <fieldset>
                <legend className="mb-2 text-sm font-medium text-gray-700">Translate into</legend>
                <label className="mb-3 flex items-start gap-3 rounded-md border border-dashed border-gray-300 bg-gray-50 p-3 hover:bg-gray-100">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4"
                    aria-label="Select every language"
                    checked={allSelected}
                    ref={(input) => {
                      // The half-way state has no attribute, only a DOM property: some
                      // languages ticked is neither checked nor unchecked.
                      if (input) input.indeterminate = targets.length > 0 && !allSelected;
                    }}
                    onChange={toggleAll}
                  />
                  <span>
                    <span className="block text-sm font-medium text-gray-800">
                      Select all {offered.length} languages
                    </span>
                    <span className="mt-1 block text-xs text-gray-600">
                      These are the languages the App Store ships in. Localisation is one of the cheapest
                      growth levers there is: every language you add opens a store front your competitors are
                      not in. Tick them all.
                    </span>
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-x-6 gap-y-1 md:grid-cols-3">
                  {languageNames
                    .filter(([code]) => code !== primary)
                    .map(([code, name]) => (
                      // One row per language, never wrapped: a name that does not fit is
                      // truncated with the full one on hover, and the code stays whole.
                      <label
                        key={code}
                        title={`${name} (${code})`}
                        className="flex items-center gap-2 rounded px-2 py-1 hover:bg-gray-50"
                      >
                        <input
                          type="checkbox"
                          className="size-4 shrink-0"
                          checked={selected.includes(code)}
                          onChange={() => toggle(code)}
                        />
                        <span className="min-w-0 flex-1 truncate text-sm text-gray-700">{name}</span>
                        <span className="shrink-0 text-xs whitespace-nowrap text-gray-400">{code}</span>
                      </label>
                    ))}
                </div>
              </fieldset>

              <p className="text-xs text-gray-500">
                Your SDK config still wins: the next translation your app asks for replaces this list with the
                one it sends.
              </p>
            </>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-gray-200 px-6 py-4">
          <span className="text-sm text-gray-500">{targets.length} languages selected</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
              disabled={isSaving}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="special-shadow bg-neo-pink hover:bg-neo-pink/90 focus:ring-neo-pink rotate-1 transform rounded-md border border-transparent px-4 py-2 text-sm font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:opacity-50"
              disabled={isSaving || isLoading || loadFailed || !primary}
            >
              {isSaving ? 'Saving...' : 'Save languages'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
