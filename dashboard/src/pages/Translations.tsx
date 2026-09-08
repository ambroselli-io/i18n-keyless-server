import { useState, useEffect, useRef, useCallback } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
  Row,
  getFilteredRowModel,
} from '@tanstack/react-table';
import API from '@app/services/api';
import type { TranslationResponse, TranslationsResponse } from '@api/src/types/responses';
import { useParams } from '@tanstack/react-router';
import { describeBranch, parseIcuBranches, serializeIcuBranches } from '@app/utils/icu-message';
import React from 'react';
import { EllipsisVerticalIcon, SparklesIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { Button } from '@app/components/ui/button';
import useUser from '@app/zustand/user';
import LanguagesModal from '@app/components/LanguagesModal';
import McpCard from '@app/components/McpCard';
import ProjectError from '@app/components/ProjectError';
import { languageNames } from '@app/utils/languages';
import InvitationMessage, { type Invitation } from '@app/components/InvitationMessage';

const columnHelper = createColumnHelper<TranslationsResponse['data']['translations'][number]>();

type TranslationRow = TranslationsResponse['data']['translations'][number];
// The language list on a row is keyed by the API's `WireLang`; the dashboard handles codes
// as plain strings, so one typed accessor for the three places that index it by variable.
type RowLang = keyof NonNullable<TranslationRow['languages']>;
const cellOf = (row: TranslationRow, lang: string) => row.languages?.[lang as RowLang];
type ReviewFilter = 'all' | 'unreviewed' | 'reviewed';
type SortOrder = 'alpha' | 'newest' | 'oldest';

/**
 * Human review. The API keeps, per row, the languages a person checked
 * (`reviewed_languages`, a comma-separated list in the dashboard's dialect) and clears a
 * language from it whenever the AI rewrites that cell. A row is "reviewed" once every
 * translated, non-source language is on the list; a row with nothing translated yet has
 * nothing to review and counts for neither side.
 */
function reviewedLanguages(row: TranslationRow): Set<string> {
  return new Set(
    String(row.reviewed_languages || '')
      .split(',')
      .filter(Boolean),
  );
}

function reviewableLanguages(row: TranslationRow, primaryLanguage: string, supportedLanguages: string[]) {
  return supportedLanguages.filter((lang) => lang !== primaryLanguage && !!cellOf(row, lang));
}

function pendingLanguages(row: TranslationRow, primaryLanguage: string, supportedLanguages: string[]) {
  const reviewed = reviewedLanguages(row);
  return reviewableLanguages(row, primaryLanguage, supportedLanguages).filter((lang) => !reviewed.has(lang));
}

/** `created_at` is a Date in the shared type and an ISO string on the wire; a fixture may omit it. */
function createdAt(row: TranslationRow) {
  const time = new Date(row.created_at as unknown as string).getTime();
  return Number.isNaN(time) ? 0 : time;
}

type ReviewHandlers = {
  /** PUT the mark for one or many languages of a row. */
  onReview: (rowId: number, languages: string[], reviewed: boolean) => Promise<void>;
  /** A value a person typed is a value a person reviewed — the API marks it, mirror that. */
  onOverridden: (rowId: number, language: string) => void;
};

const ReviewCheckbox = ({
  row,
  language,
  languageName,
  onReview,
}: {
  row: TranslationRow;
  language: string;
  languageName: string;
  onReview: ReviewHandlers['onReview'];
}) => {
  const reviewed = reviewedLanguages(row).has(language);
  return (
    <label
      className={`mt-1 flex w-fit cursor-pointer items-center gap-1.5 px-2 text-xs ${
        reviewed ? 'text-green-700' : 'text-gray-400 hover:text-gray-600'
      }`}
    >
      <input
        type="checkbox"
        className="accent-green-600"
        checked={reviewed}
        onChange={(e) => onReview(row.id, [language], e.target.checked)}
        aria-label={`${languageName} reviewed`}
      />
      {reviewed ? 'Reviewed' : 'Mark as reviewed'}
    </label>
  );
};

const TrailingSpaces = ({ text }: { text: string }) => {
  if (!text) return text;

  // Match both leading and trailing spaces
  const matches = text.match(/^(\s*)(.*?)(\s*)$/);
  if (!matches) return text;

  const [_, leadingSpaces, content, trailingSpaces] = matches;

  return (
    <>
      {leadingSpaces && <span className="text-gray-400">{'_'.repeat(leadingSpaces.length)}</span>}
      {content}
      {trailingSpaces && <span className="text-gray-400">{'_'.repeat(trailingSpaces.length)}</span>}
    </>
  );
};

const TruncatedText = ({ text, maxLines = 2 }: { text: string; maxLines?: number }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [needsTruncation, setNeedsTruncation] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (textRef.current && measureRef.current) {
      const lineHeight = parseInt(getComputedStyle(textRef.current).lineHeight);
      const maxHeight = lineHeight * maxLines;
      const actualHeight = measureRef.current.scrollHeight;
      setNeedsTruncation(actualHeight > maxHeight);
    }
  }, [text, maxLines]);

  const toggleExpanded = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsExpanded(!isExpanded);
  };

  return (
    <div className="relative">
      {/* Hidden element to measure full text height */}
      <div
        ref={measureRef}
        className="pointer-events-none absolute top-0 left-0 break-words whitespace-pre-wrap opacity-0"
        style={{ width: textRef.current?.offsetWidth || 'auto' }}
        aria-hidden="true"
      >
        <TrailingSpaces text={text || '-'} />
      </div>

      {/* Visible text */}
      <div
        ref={textRef}
        className={`break-words whitespace-pre-wrap ${
          !isExpanded && needsTruncation ? `overflow-hidden` : ''
        }`}
        style={{
          maxHeight: !isExpanded && needsTruncation ? `${maxLines * 1.5}em` : 'none',
          lineHeight: '1.5em',
        }}
      >
        <TrailingSpaces text={text || '-'} />
      </div>

      {/* Show more/less button */}
      {needsTruncation && (
        <button
          onClick={toggleExpanded}
          className="mt-1 text-xs text-blue-600 hover:text-blue-800 focus:underline focus:outline-hidden"
        >
          {isExpanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
};

/**
 * A plural / select cell, one line per form: `one`, `few`, `other`, a select value. The
 * raw `{count, plural, ...}` message the model wrote never shows; `parseIcuBranches`
 * returns null for anything else and the caller renders the plain text.
 */
const IcuForms = ({ forms }: { forms: NonNullable<ReturnType<typeof parseIcuBranches>> }) => (
  <dl className="flex flex-col gap-0.5" data-testid="icu-forms">
    {forms.branches.map(({ key, body }) => (
      <div key={key} className="flex gap-2">
        <dt className="shrink-0 text-xs text-gray-500 uppercase" title={describeBranch(forms.kind, key)}>
          {key}
        </dt>
        <dd className="break-words whitespace-pre-wrap">
          {forms.prefix}
          {body}
          {forms.suffix}
        </dd>
      </div>
    ))}
  </dl>
);

const EditableCell = React.memo(
  React.forwardRef<
    HTMLInputElement,
    {
      value: string;
      language: string;
      rowId: number;
      apiKey: string;
      onSaved?: (language: string) => void;
    }
  >(({ value: initialValue, language, rowId, apiKey, onSaved }, ref) => {
    const [isEditing, setIsEditing] = useState(false);
    const [value, setValue] = useState(initialValue);
    const [error, setError] = useState<string | null>(null);

    // Follow the prop when the row is replaced from outside — which is what "Translate to
    // all languages" does. The displayed text lives in state so a save can show the new
    // value without waiting for a refetch, and state does not reset on its own when props
    // change. This used to appear to work only because the table rebuilt its columns on
    // every render and remounted the cell; with the columns array memoised, nothing forces
    // that remount any more. React's documented pattern for adjusting state to a prop:
    // compare against the previous prop during render, no effect and no extra commit.
    const [lastInitialValue, setLastInitialValue] = useState(initialValue);
    if (initialValue !== lastInitialValue) {
      setLastInitialValue(initialValue);
      setValue(initialValue);
    }

    // A plural / select cell (one ICU block written by the model) is shown and edited one
    // form per line, never as the raw `{count, plural, ...}` string. Anything the small
    // parser does not understand stays a plain text cell.
    const forms = parseIcuBranches(value);

    if (!isEditing) {
      return (
        <div
          onClick={() => setIsEditing(true)}
          className="flex min-h-10 cursor-pointer flex-col rounded border border-transparent px-2 py-1 hover:border-gray-200"
        >
          {forms ? <IcuForms forms={forms} /> : <TruncatedText text={value || '-'} />}
          {error && <div className="text-sm text-red-500">{error}</div>}
        </div>
      );
    }

    return (
      <form
        className="flex min-h-10 flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.target as HTMLFormElement;
          // One input per form of a plural / select cell, joined back into the message; the
          // plain cell is the single `translation` input.
          const nextValue = forms
            ? serializeIcuBranches({
                ...forms,
                branches: forms.branches.map(({ key }) => ({
                  key,
                  body: (form.elements.namedItem(`branch:${key}`) as HTMLInputElement).value,
                })),
              })
            : (form.elements.namedItem('translation') as HTMLInputElement).value;
          // No try/catch: `API.put` resolves even on a transport failure — `execute` catches
          // and returns `{ ok: false, error }` — and nothing below reads through
          // `response.data`, so there is nothing here that can throw.
          const response = await API.put({
            path: `/project/translations/${rowId}`,
            headers: { Authorization: `Bearer ${apiKey}` },
            body: { language, value: nextValue },
          });
          if (response.ok) {
            setValue(nextValue);
            setError(null);
            setIsEditing(false);
            onSaved?.(language);
          } else {
            setError(response.error || 'Failed to update translation');
          }
        }}
      >
        {forms ? (
          forms.branches.map(({ key, body }, index) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <span className="w-16 shrink-0 text-xs text-gray-500 uppercase" title={describeBranch(forms.kind, key)}>
                {key}
              </span>
              <input
                ref={index === 0 ? ref : undefined}
                name={`branch:${key}`}
                aria-label={`${describeBranch(forms.kind, key)} form`}
                type="text"
                defaultValue={body}
                className="w-full rounded border px-2 py-1"
                autoFocus={index === 0}
              />
            </label>
          ))
        ) : (
          <input
            ref={ref}
            name="translation"
            type="text"
            defaultValue={value}
            className="w-full rounded border px-2 py-1"
            autoFocus
          />
        )}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setIsEditing(false);
              setError(null);
            }}
            className="rounded border px-2 py-1 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button type="submit" className="rounded bg-blue-500 px-2 py-1 text-white hover:bg-blue-600">
            Save
          </button>
        </div>
        {error && <div className="text-sm text-red-500">{error}</div>}
      </form>
    );
  }),
);

type ColumnSearchState = {
  visibility: Record<string, boolean>;
  values: Record<string, string>;
};

type ColumnHeaderProps = {
  title: string;
  onSearch: (value: string) => void;
  isSearchVisible: boolean;
  onSearchVisibilityChange: (visible: boolean) => void;
  searchValue: string;
};

const ColumnHeader = ({
  title,
  onSearch,
  isSearchVisible,
  onSearchVisibilityChange,
  searchValue,
}: ColumnHeaderProps) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isSearchVisible) {
      inputRef.current?.focus();
    }
  }, [isSearchVisible]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="font-medium">{title}</span>
        <button
          onClick={() => onSearchVisibilityChange(!isSearchVisible)}
          className="rounded p-1 hover:bg-gray-100"
        >
          <MagnifyingGlassIcon className="size-4 text-gray-500" />
        </button>
      </div>
      {isSearchVisible && (
        <input
          ref={inputRef}
          type="text"
          placeholder="Search"
          value={searchValue}
          className="w-full rounded border px-2 py-1 text-sm"
          onChange={(e) => onSearch(e.target.value)}
        />
      )}
    </div>
  );
};

/**
 * The search state the header cells need, handed to the table as `meta`.
 *
 * It deliberately does NOT travel in the `columns` array. The array is memoised on the
 * language list alone, so it keeps the same identity while the user types; putting the
 * search state in it would rebuild the array on every keystroke, remount the header input,
 * and drop the characters after the first. `meta` is re-read on each render instead.
 */
interface TranslationsTableMeta {
  columnSearch: ColumnSearchState;
  setColumnSearch: React.Dispatch<React.SetStateAction<ColumnSearchState>>;
}

const columns = (
  primaryLanguage: TranslationsResponse['data']['primaryLanguage'],
  supportedLanguages: TranslationsResponse['data']['supportedLanguages'],
  key: string,
  setTranslations: React.Dispatch<React.SetStateAction<TranslationsResponse['data']['translations']>>,
  review: ReviewHandlers,
) => {
  // Create a map of language codes to their full names
  const languageMap = Object.fromEntries(languageNames);

  // Filter out the primary language from supported languages
  const otherLanguages = supportedLanguages.filter((code) => code !== primaryLanguage);

  const handleSearchVisibilityChange = (
    setColumnSearch: TranslationsTableMeta['setColumnSearch'],
    targetLangCode: string,
    isVisible: boolean,
  ) => {
    setColumnSearch((prev) => {
      const currentOtherLanguages = supportedLanguages.filter((l) => l !== primaryLanguage);
      const allActualColumnLanguages = [primaryLanguage, ...currentOtherLanguages];

      let updatedVisibility: Record<string, boolean>;

      if (isVisible) {
        // When a search is activated (isVisible = true) for targetLangCode,
        // it becomes the only visible search. All others are hidden.
        updatedVisibility = {}; // Start with a fresh visibility object
        allActualColumnLanguages.forEach((lang) => {
          updatedVisibility[lang] = lang === targetLangCode;
        });
      } else {
        // When a search is deactivated (isVisible = false) for targetLangCode,
        // only its visibility is set to false. Others remain as they were.
        updatedVisibility = { ...prev.visibility, [targetLangCode]: false };
      }

      return {
        ...prev, // Preserve other parts of columnSearch state like 'values'
        visibility: updatedVisibility,
      };
    });
  };

  return [
    columnHelper.accessor('namespace', {
      header: () => <span className="font-medium">Namespace</span>,
      cell: (info) => (
        <span className="inline-block rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
          {String(info.getValue() || 'default')}
        </span>
      ),
      size: 140,
    }),
    // Read languages from the `languages` map, never from the flat row keys: Indonesian's
    // code is `id`, which the flat row uses for the row's own primary key.
    columnHelper.accessor((row) => row.languages?.[primaryLanguage], {
      id: `language-${primaryLanguage}`,
      header: ({ column, table }) => {
        const { columnSearch, setColumnSearch } = table.options.meta as TranslationsTableMeta;
        return (
          <ColumnHeader
            title={languageMap[primaryLanguage] || primaryLanguage}
            onSearch={(value) => {
              column.setFilterValue(value);
              setColumnSearch((prev) => ({
                ...prev,
                values: { ...prev.values, [primaryLanguage]: value },
              }));
            }}
            isSearchVisible={columnSearch.visibility[primaryLanguage] || false}
            onSearchVisibilityChange={(visible) =>
              handleSearchVisibilityChange(setColumnSearch, primaryLanguage, visible)
            }
            searchValue={columnSearch.values[primaryLanguage] || ''}
          />
        );
      },
      cell: (info) => {
        const value = String(info.getValue() || '');
        // A plural / select row: the primary cell holds the forms the model wrote
        const forms = parseIcuBranches(value);
        // Assuming 'context' is a field on your translation object
        const contextValue = info.row.original.context as string | undefined;
        const hasAnyTranslation = supportedLanguages.find(
          (key) => key !== primaryLanguage && !!info.row.original.languages?.[key],
        );

        return (
          <div className="flex min-h-10 flex-col border border-transparent px-2 py-1">
            <div className="flex items-center gap-2">
              <div className="grow">
                {forms ? <IcuForms forms={forms} /> : <TruncatedText text={value || '-'} />}
                {contextValue && (
                  <div className="mt-1 ml-2 text-xs text-gray-500 italic">
                    <TruncatedText text={contextValue} maxLines={1} />
                  </div>
                )}
              </div>
              {!hasAnyTranslation && (
                <button
                  className="rounded p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-700"
                  title="Translate to all languages"
                  onClick={async () => {
                    try {
                      await API.post({
                        path: '/translate',
                        credentials: 'omit',
                        headers: { Authorization: `Bearer ${key}` },
                        body: {
                          key: value,
                          primaryLanguage,
                          languages: supportedLanguages,
                          context: contextValue,
                        },
                      }).then((response: TranslationResponse) => {
                        if (response.ok && response.data.translation) {
                          setTranslations((translations) =>
                            translations.map((t) =>
                              t.id === info.row.original.id ? response.data.translation! : t,
                            ),
                          );
                        }
                      });
                    } catch (err) {
                      console.error('Error triggering translation:', err);
                    }
                  }}
                >
                  <SparklesIcon className="size-5" />
                </button>
              )}
            </div>
          </div>
        );
      },
      size: 450,
    }),
    ...otherLanguages.map((code) =>
      columnHelper.accessor((row) => row.languages?.[code], {
        id: `language-${code}`,
        header: ({ column, table }) => {
          const { columnSearch, setColumnSearch } = table.options.meta as TranslationsTableMeta;
          return (
            <ColumnHeader
              title={languageMap[code] || code}
              onSearch={(value) => {
                column.setFilterValue(value);
                setColumnSearch((prev) => ({
                  ...prev,
                  values: { ...prev.values, [code]: value },
                }));
              }}
              isSearchVisible={columnSearch.visibility[code] || false}
              onSearchVisibilityChange={(visible) =>
                handleSearchVisibilityChange(setColumnSearch, code, visible)
              }
              searchValue={columnSearch.values[code] || ''}
            />
          );
        },
        cell: (info) => {
          const value = String(info.getValue() || '');
          return (
            <div className="flex flex-col">
              <EditableCell
                value={value}
                language={code}
                rowId={info.row.original.id}
                apiKey={key}
                onSaved={(language) => review.onOverridden(info.row.original.id, language)}
              />
              {value && (
                <ReviewCheckbox
                  row={info.row.original}
                  language={code}
                  languageName={languageMap[code] || code}
                  onReview={review.onReview}
                />
              )}
            </div>
          );
        },
        size: 450,
      }),
    ),
  ];
};

const AlphabetNav = ({ onLetterClick }: { onLetterClick: (letter: string) => void }) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  return (
    <div className="flex flex-wrap justify-start gap-1">
      {alphabet.map((letter) => (
        <button
          key={letter}
          onClick={() => onLetterClick(letter)}
          className="rounded bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-200 focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 focus:outline-hidden"
          aria-label={`Scroll to letter ${letter}`}
        >
          {letter}
        </button>
      ))}
    </div>
  );
};

const ContextMenu = React.forwardRef<
  HTMLDivElement,
  { x: number; y: number; onClose: () => void; onDelete: () => void; isVisible: boolean }
>(({ x, y, onClose, onDelete, isVisible }, ref) => (
  <div
    ref={ref}
    className={`fixed z-50 rounded border border-gray-200 bg-white py-1 shadow-lg ${
      isVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
    }`}
    style={{ left: x, top: y }}
  >
    <button
      className="w-full px-4 py-2 text-left text-red-600 hover:bg-gray-100"
      onClick={() => {
        onDelete();
        onClose();
      }}
    >
      Delete translation
    </button>
  </div>
));

const TableRow = React.memo(
  ({
    row,
    onDelete,
  }: {
    row: Row<TranslationsResponse['data']['translations'][number]>;
    onDelete: (id: string) => void;
  }) => {
    const [contextMenu, setContextMenu] = useState<{ x: number; y: number; isVisible: boolean }>({
      x: 0,
      y: 0,
      isVisible: false,
    });
    const contextMenuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
      const handleClickOutside = (event: MouseEvent) => {
        if (contextMenuRef.current && !contextMenuRef.current.contains(event.target as Node)) {
          setContextMenu((prev) => ({ ...prev, isVisible: false }));
        }
      };

      if (contextMenu.isVisible) {
        document.addEventListener('mousedown', handleClickOutside);
      }

      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
      };
    }, [contextMenu.isVisible]);

    return (
      <tr id={`translation-${row.original.id}`} className="group border-b border-gray-200 hover:bg-gray-50">
        <td className="w-12 px-2 py-2">
          <button
            className="invisible rounded p-1.5 text-gray-500 group-hover:visible hover:bg-gray-100 hover:text-gray-700"
            onClick={(e) => {
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              setContextMenu({
                x: rect.left,
                y: rect.bottom,
                isVisible: true,
              });
            }}
            title="Actions"
          >
            <EllipsisVerticalIcon className="size-5" />
          </button>
        </td>
        {row.getVisibleCells().map((cell) => (
          <td key={cell.id} className="w-96 px-4 py-2">
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </td>
        ))}

        <ContextMenu
          ref={contextMenuRef}
          x={contextMenu.x}
          y={contextMenu.y}
          isVisible={contextMenu.isVisible}
          onClose={() => setContextMenu((prev) => ({ ...prev, isVisible: false }))}
          onDelete={() => onDelete(row.original.id.toString())}
        />
      </tr>
    );
  },
);

// Define the type for a single translation item, using the existing response type
type TranslationItem = TranslationsResponse['data']['translations'][number];

interface AddTranslationFormProps {
  apiKey: string;
  primaryLanguage: string;
  supportedLanguages: string[];
  onTranslationAdded: (newTranslation: TranslationItem) => void;
  onCancel: () => void;
}

const AddTranslationForm: React.FC<AddTranslationFormProps> = ({
  apiKey,
  primaryLanguage,
  supportedLanguages,
  onTranslationAdded,
  onCancel,
}) => {
  const [text, setText] = useState('');
  const [context, setContext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const textInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    textInputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) {
      setError('Text for the primary language cannot be empty.');
      return;
    }
    setError(null);
    setIsSubmitting(true);

    const payload: { key: string; primaryLanguage: string; languages: string[]; context?: string } = {
      key: text,
      primaryLanguage: primaryLanguage,
      languages: supportedLanguages,
    };
    if (context.trim()) {
      payload.context = context.trim();
    }

    API.post({
      path: '/translate', // Changed to /translate endpoint
      credentials: 'omit',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: payload,
    })
      .then((response: TranslationResponse) => {
        if (response.ok && response.data && response.data.translation) {
          onTranslationAdded(response.data.translation as TranslationItem);
          setText('');
          setContext('');
          onCancel(); // Close the form
        } else {
          setError(
            response.error ||
              'Failed to add translation. Please check the API response structure or endpoint.',
          );
        }
      })
      .catch((err) => {
        setError('An unexpected error occurred while adding the translation.');
        console.error('Error adding translation:', err);
      })
      .finally(() => {
        setIsSubmitting(false);
      });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mb-6 w-full max-w-prose space-y-4 rounded-md border bg-white p-4 shadow-xs"
    >
      <h2 className="text-xl font-semibold text-gray-700">Add New Translation</h2>
      <div>
        <label htmlFor="translation-text" className="mb-1 block text-sm font-medium text-gray-700">
          Text ({primaryLanguage.toUpperCase()}) <span className="text-red-500">*</span>
        </label>
        <input
          ref={textInputRef}
          id="translation-text"
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full rounded-md border border-gray-300 px-3 py-2 shadow-xs focus:border-blue-500 focus:ring-blue-500 sm:text-sm"
          required
        />
      </div>
      <div>
        <label htmlFor="translation-context" className="mb-1 block text-sm font-medium text-gray-700">
          Context (Optional)
        </label>
        <input
          id="translation-context"
          type="text"
          value={context}
          onChange={(e) => setContext(e.target.value)}
          className="w-full rounded-md border border-gray-300 px-3 py-2 shadow-xs focus:border-blue-500 focus:ring-blue-500 sm:text-sm"
          placeholder="e.g., button_label, error_message"
        />
      </div>
      {error && <div className="text-sm text-red-600">{error}</div>}
      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
          disabled={isSubmitting}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="special-shadow bg-neo-pink hover:bg-neo-pink/90 focus:ring-neo-pink rotate-1 transform rounded-md border border-transparent px-4 py-2 text-sm font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:opacity-50"
          disabled={isSubmitting}
        >
          {isSubmitting ? 'Adding...' : 'Add Translation'}
        </button>
      </div>
    </form>
  );
};

// Define types for User and Project Team
interface ProjectUser {
  id: string; // Or number, depending on your User model
  email: string;
  // Add other relevant user fields if needed
}

interface TeamManagementModalProps {
  apiKey: string;
  projectOwnerEmail: string;
  onClose: () => void;
  show: boolean;
  // We'll need a way to get the current user's email to compare with projectOwnerEmail
  // For now, let's assume we can get it or it's passed in.
  // currentUserEmail: string;
}

const TeamManagementModal: React.FC<TeamManagementModalProps> = ({
  apiKey,
  projectOwnerEmail,
  onClose,
  show,
  // currentUserEmail,
}) => {
  const [users, setUsers] = useState<ProjectUser[]>([]);
  const [isLoadingUsers, setIsLoadingUsers] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const modalBodyRef = useRef<HTMLDivElement>(null);
  const user = useUser((state) => state.user);

  const currentUserEmail = user?.email;

  // The owner manages the team, and so does an admin of the instance.
  const isCurrentUserOwner = currentUserEmail === projectOwnerEmail || !!user?.is_admin;

  const fetchUsers = useCallback(async () => {
    setIsLoadingUsers(true);
    setError(null);
    try {
      const response = await API.get({
        path: `/project/users`,
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (response.ok) {
        setUsers(response.data.users);
      } else {
        setError(response.error || 'Failed to fetch users.');
      }
    } catch (err) {
      setError('An unexpected error occurred while fetching users.');
      console.error('Error fetching users:', err);
    } finally {
      setIsLoadingUsers(false);
    }
  }, [apiKey]);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]); // Added projectOwnerEmail to dep array for the mock

  const handleRemoveUser = async (userIdToRemove: string, userEmailToRemove: string) => {
    if (!window.confirm(`Are you sure you want to remove ${userEmailToRemove} from this project?`)) {
      return;
    }
    // No try/catch: `API.post` resolves even on a transport failure, and nothing below
    // reads through `response.data`.
    const response = await API.post({
      path: '/project/remove-user-from-project',
      headers: { Authorization: `Bearer ${apiKey}` }, // API key identifies the project
      body: { email: userEmailToRemove }, // Backend expects the email of the user to remove
    });

    if (response.ok) {
      setUsers((prevUsers) => prevUsers.filter((user) => user.id !== userIdToRemove));
    } else {
      setError(response.error || `Failed to remove ${userEmailToRemove}.`);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    // `form.elements.namedItem(...)` rather than `form.email`, which is a legacy getter
    // browsers implement and jsdom does not. It also drops the `@ts-expect-error` this
    // line used to need. Same reason as in routes/Login.tsx and components/NewProject.tsx.
    const form = e.currentTarget as HTMLFormElement;
    const email = (form.elements.namedItem('email') as HTMLInputElement).value;
    if (!email.trim()) {
      setError('Email cannot be empty.');
      return;
    }
    setInvitation(null);
    setNotice(null);
    const response = await API.post({
      path: '/project/add-user-to-project',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: { email },
    });
    if (response.ok) {
      // The product sends no email: a newcomer gets a message to forward, a member who
      // already has an account just logs in.
      if (response.data?.invitation) {
        setInvitation(response.data.invitation);
      } else {
        setNotice(`${email} already has an account and can log in.`);
      }
      form.reset();
      fetchUsers();
    } else {
      setError(response.error || 'Failed to add user to project.');
    }
  };

  // Clicking outside the modal content to close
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div ref={modalBodyRef} className="w-full max-w-lg space-y-4 rounded-md border bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold text-gray-700">Team</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close modal">
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <ProjectError error={error} />
        {invitation && <InvitationMessage invitation={invitation} />}
        {notice && (
          <div role="status" className="text-sm text-gray-700">
            {notice}
          </div>
        )}

        {isLoadingUsers ? (
          <div className="text-gray-600">Loading team members...</div>
        ) : users.length > 0 ? (
          <ul className="max-h-72 space-y-3 overflow-y-auto">
            {users.map((user) => (
              <li
                key={user.id}
                className="flex items-center justify-between rounded-md border p-3 hover:bg-gray-50"
              >
                <span className="text-sm text-gray-700">
                  {user.email}
                  {user.email === projectOwnerEmail && (
                    <span className="text-neo-pink ml-2 text-xs font-semibold">(Owner)</span>
                  )}
                  {user.email === currentUserEmail && user.email !== projectOwnerEmail && (
                    <span className="ml-2 text-xs text-gray-500">(You)</span>
                  )}
                </span>
                {isCurrentUserOwner && user.email !== projectOwnerEmail && (
                  <button
                    onClick={() => handleRemoveUser(user.id, user.email)}
                    className="rounded bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-100"
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
            {isCurrentUserOwner && (
              <li className="p-3 hover:bg-gray-50">
                <form onSubmit={handleAddUser} className="flex items-center justify-between gap-3">
                  <input
                    type="email"
                    name="email"
                    placeholder="Add user email"
                    className="w-full rounded-md border border-gray-300 px-3 py-2 shadow-xs focus:border-blue-500 focus:ring-blue-500 sm:text-sm"
                  />
                  <button
                    type="submit"
                    className="special-shadow bg-neo-pink hover:bg-neo-pink/90 focus:ring-neo-pink rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
                  >
                    Add
                  </button>
                </form>
              </li>
            )}
          </ul>
        ) : (
          <div className="text-sm text-gray-500">No users found for this project.</div>
        )}
      </div>
    </div>
  );
};

/**
 * The one-by-one review: one row at a time, so a reviewer reads a sentence and its
 * translations without the whole table around it. The queue is every row of the current
 * namespace, in the current order, with at least one language left to check; a row leaves
 * the queue the moment its last language is checked, so "Approve all" moves on by itself.
 */
const ReviewPanel = ({
  row,
  index,
  total,
  primaryLanguage,
  supportedLanguages,
  apiKey,
  review,
  onPrevious,
  onSkip,
  onExit,
}: {
  row: TranslationRow | undefined;
  index: number;
  total: number;
  primaryLanguage: string;
  supportedLanguages: string[];
  apiKey: string;
  review: ReviewHandlers;
  onPrevious: () => void;
  onSkip: () => void;
  onExit: () => void;
}) => {
  const languageMap = Object.fromEntries(languageNames);
  if (!row) {
    return (
      <div className="mx-8 mb-6 max-w-3xl rounded-md border bg-white p-6 shadow-xs">
        <h2 className="text-xl font-semibold text-gray-700">Nothing left to review</h2>
        <p className="mt-2 text-sm text-gray-600">Every translated language of every row has been checked.</p>
        <button
          type="button"
          onClick={onExit}
          className="mt-4 rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Back to the table
        </button>
      </div>
    );
  }
  const reviewable = reviewableLanguages(row, primaryLanguage, supportedLanguages);
  const pending = pendingLanguages(row, primaryLanguage, supportedLanguages);
  const source = String(cellOf(row, primaryLanguage) || row.source_text || '');
  return (
    <div className="mx-8 mb-6 max-w-3xl rounded-md border bg-white p-6 shadow-xs" data-testid="review-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-gray-700">
          Review {index + 1} of {total}
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onPrevious}
            disabled={index === 0}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Previous
          </button>
          <button
            type="button"
            onClick={onSkip}
            disabled={index >= total - 1}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={onExit}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Back to the table
          </button>
        </div>
      </div>

      <div className="mt-5">
        <div className="flex items-center gap-2 text-xs text-gray-500 uppercase">
          {languageMap[primaryLanguage] || primaryLanguage}
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700 normal-case">
            {String(row.namespace || 'default')}
          </span>
        </div>
        {parseIcuBranches(source) ? (
          <div className="mt-1 text-lg text-gray-900">
            <IcuForms forms={parseIcuBranches(source)!} />
          </div>
        ) : (
          <p className="mt-1 text-lg break-words whitespace-pre-wrap text-gray-900">{source}</p>
        )}
        {row.context && <p className="mt-1 text-sm text-gray-500 italic">{String(row.context)}</p>}
      </div>

      <ul className="mt-5 divide-y divide-gray-200 border-t border-b border-gray-200">
        {reviewable.map((code) => (
          <li
            key={`${row.id}-${code}`}
            className="flex flex-col gap-2 py-3 md:flex-row md:items-start md:gap-4"
          >
            <div className="w-40 shrink-0 pt-1 text-sm font-medium text-gray-700">
              {languageMap[code] || code}
            </div>
            <div className="grow">
              <EditableCell
                value={String(cellOf(row, code) || '')}
                language={code}
                rowId={row.id}
                apiKey={apiKey}
                onSaved={(language) => review.onOverridden(row.id, language)}
              />
              <ReviewCheckbox
                row={row}
                language={code}
                languageName={languageMap[code] || code}
                onReview={review.onReview}
              />
            </div>
          </li>
        ))}
      </ul>

      <div className="mt-5 flex items-center justify-between gap-3">
        <span className="text-sm text-gray-600">
          {pending.length} of {reviewable.length} languages left to check
        </span>
        <Button
          type="button"
          onClick={() => review.onReview(row.id, pending, true)}
          disabled={pending.length === 0}
          className="special-shadow bg-neo-green hover:bg-neo-green/90 focus:ring-neo-green -rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:opacity-50"
        >
          Approve all languages
        </Button>
      </div>
    </div>
  );
};

export default function Translations() {
  const [translations, setTranslations] = useState<TranslationsResponse['data']['translations']>([]);
  const [primaryLanguage, setPrimaryLanguage] =
    useState<TranslationsResponse['data']['primaryLanguage']>('fr');
  const [supportedLanguages, setSupportedLanguages] = useState<
    TranslationsResponse['data']['supportedLanguages']
  >([]);

  const [apiKeyInfos, setApiKeyInfos] = useState<TranslationsResponse['data']['apiKeyInfos'] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showMissingOnly, setShowMissingOnly] = useState(false);
  const [namespaceFilter, setNamespaceFilter] = useState<string>('');
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [sortOrder, setSortOrder] = useState<SortOrder>('alpha');
  const [reviewMode, setReviewMode] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);
  // A refused review mark is a line under the toolbar, not the full-screen error: the table
  // is still right, only the tick did not stick.
  const [reviewError, setReviewError] = useState<string | null>(null);
  // `strict: false`: this page is mounted by routes/_layout.translations.$key.tsx, but
  // it must also render under the bare router the test harness builds.
  const { key = '' } = useParams({ strict: false });
  const [columnSearch, setColumnSearch] = useState<ColumnSearchState>({
    visibility: {},
    values: {},
  });
  const [showAddTranslationForm, setShowAddTranslationForm] = useState(false);
  const [showTeamManagementModal, setShowTeamManagementModal] = useState(false);
  const [showLanguagesModal, setShowLanguagesModal] = useState(false);
  const [showMcpCard, setShowMcpCard] = useState(false);
  const [scrollToId, setScrollToId] = useState<number | string | null>(null);

  const availableNamespaces = React.useMemo(() => {
    const set = new Set<string>();
    for (const translation of translations) {
      set.add(String(translation.namespace || 'default'));
    }
    return Array.from(set).sort();
  }, [translations]);

  // The namespace and the order, shared by the table and the review queue.
  const orderedTranslations = React.useMemo(() => {
    let rows = translations;
    if (namespaceFilter) {
      rows = rows.filter((translation) => String(translation.namespace || 'default') === namespaceFilter);
    }
    if (sortOrder === 'newest') rows = [...rows].sort((a, b) => createdAt(b) - createdAt(a));
    if (sortOrder === 'oldest') rows = [...rows].sort((a, b) => createdAt(a) - createdAt(b));
    return rows;
  }, [translations, namespaceFilter, sortOrder]);

  const filteredTranslations = React.useMemo(() => {
    let rows = orderedTranslations;
    if (showMissingOnly) {
      rows = rows.filter((translation) =>
        supportedLanguages.some((lang) => !translation[lang as keyof typeof translation]),
      );
    }
    if (reviewFilter === 'unreviewed') {
      rows = rows.filter((row) => pendingLanguages(row, primaryLanguage, supportedLanguages).length > 0);
    }
    if (reviewFilter === 'reviewed') {
      rows = rows.filter(
        (row) =>
          reviewableLanguages(row, primaryLanguage, supportedLanguages).length > 0 &&
          pendingLanguages(row, primaryLanguage, supportedLanguages).length === 0,
      );
    }
    return rows;
  }, [orderedTranslations, primaryLanguage, supportedLanguages, showMissingOnly, reviewFilter]);

  const reviewQueue = React.useMemo(
    () =>
      orderedTranslations.filter(
        (row) => pendingLanguages(row, primaryLanguage, supportedLanguages).length > 0,
      ),
    [orderedTranslations, primaryLanguage, supportedLanguages],
  );
  const safeReviewIndex = Math.max(0, Math.min(reviewIndex, reviewQueue.length - 1));

  const reviewStats = React.useMemo(() => {
    let reviewable = 0;
    let done = 0;
    for (const row of translations) {
      if (reviewableLanguages(row, primaryLanguage, supportedLanguages).length === 0) continue;
      reviewable += 1;
      if (pendingLanguages(row, primaryLanguage, supportedLanguages).length === 0) done += 1;
    }
    return { reviewable, done };
  }, [translations, primaryLanguage, supportedLanguages]);

  const onReview = useCallback<ReviewHandlers['onReview']>(
    async (rowId, languages, reviewed) => {
      if (languages.length === 0) return;
      const response = await API.put({
        path: `/project/translations/${rowId}/review`,
        headers: { Authorization: `Bearer ${key}` },
        body: { languages, reviewed },
      });
      if (response.ok && response.data?.translation) {
        const list = String(response.data.translation.reviewed_languages || '');
        setTranslations((prev) => prev.map((t) => (t.id === rowId ? { ...t, reviewed_languages: list } : t)));
        setReviewError(null);
      } else {
        setReviewError(response.error || 'Failed to save the review');
      }
    },
    [key],
  );

  const onOverridden = useCallback<ReviewHandlers['onOverridden']>((rowId, language) => {
    setTranslations((prev) =>
      prev.map((t) => {
        if (t.id !== rowId) return t;
        const list = String(t.reviewed_languages || '')
          .split(',')
          .filter(Boolean);
        if (!list.includes(language)) list.push(language);
        return { ...t, reviewed_languages: list.join(',') };
      }),
    );
  }, []);

  const reviewHandlers = React.useMemo<ReviewHandlers>(
    () => ({ onReview, onOverridden }),
    [onReview, onOverridden],
  );

  // Memoised on the language list alone. TanStack requires a stable `columns` reference:
  // a fresh array every render remounts each header, which is what made the column search
  // box lose every character after the first. Search state reaches the headers via `meta`.
  const tableColumns = React.useMemo(
    () => columns(primaryLanguage, supportedLanguages, key, setTranslations, reviewHandlers),
    [primaryLanguage, supportedLanguages, key, reviewHandlers],
  );

  const table = useReactTable({
    data: filteredTranslations,
    columns: tableColumns,
    meta: { columnSearch, setColumnSearch } satisfies TranslationsTableMeta,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    initialState: {
      pagination: {
        pageSize: 1000,
      },
    },
  });

  const handleDeleteTranslation = async (rowId: string) => {
    try {
      const response = await API.delete({
        path: `/project/translations/${rowId}`,
        headers: {
          Authorization: `Bearer ${key}`,
        },
      });
      if (response.ok) {
        setTranslations((prev) => prev.filter((t) => t.id !== Number(rowId)));
      } else {
        setError(response.error || 'Failed to delete translation');
      }
    } catch (err) {
      setError('Failed to delete translation');
      console.error('Error deleting translation:', err);
    }
  };

  const handleExportJson = async () => {
    const response = await API.getBlob({
      path: '/project/translations/export',
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!response.ok) {
      setError(response.error || 'Failed to export translations');
      return;
    }
    const url = URL.createObjectURL(response.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = response.filename || `${apiKeyInfos?.app_name || key}-translations.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleTranslationAdded = (newTranslation: TranslationItem) => {
    setTranslations((prevTranslations) => [newTranslation, ...prevTranslations]);
    // Optionally, you might want to re-sort or scroll to the new item
    setShowAddTranslationForm(false);
  };

  const fetchTranslations = useCallback(async () => {
    try {
      const response: TranslationsResponse = await API.get({
        path: '/project/translations',
        headers: {
          Authorization: `Bearer ${key}`,
        },
      });
      // No logging of `response.data` before this check: an error response carries no
      // `data`, so reading through it threw, the catch below replaced the API's message
      // with the generic one, and the `else` branch was unreachable.
      if (response.ok) {
        setTranslations(response.data.translations);
        setPrimaryLanguage(response.data.primaryLanguage);
        setSupportedLanguages(response.data.supportedLanguages);
        setApiKeyInfos(response.data.apiKeyInfos);
      } else {
        setError(response.error || 'Failed to fetch translations');
      }
    } catch (err) {
      setError('Failed to fetch translations');
      console.error('Error fetching translations:', err);
    } finally {
      setIsLoading(false);
    }
  }, [key]);

  useEffect(() => {
    fetchTranslations();
  }, [fetchTranslations]);

  const pageIndex = table.getState().pagination.pageIndex;

  useEffect(() => {
    if (scrollToId !== null) {
      const rowElement = document.getElementById(`translation-${scrollToId}`);
      if (rowElement) {
        rowElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        console.warn(`Row element with id 'translation-${scrollToId}' not found after page change.`);
      }
      setScrollToId(null);
    }
  }, [pageIndex, scrollToId, filteredTranslations]);

  const handleLetterClick = (letter: string) => {
    if (!primaryLanguage || filteredTranslations.length === 0) {
      alert('Translations are not loaded yet or primary language is not set.');
      return;
    }

    let targetItem: TranslationItem | undefined;
    let targetItemIndex = -1;

    for (let i = 0; i < filteredTranslations.length; i++) {
      const item = filteredTranslations[i];
      const primaryTextValue = item.languages?.[primaryLanguage];
      const primaryText = String(primaryTextValue || '').toUpperCase();

      if (primaryText.startsWith(letter.toUpperCase())) {
        targetItem = item;
        targetItemIndex = i;
        break;
      }
    }

    if (targetItem && targetItem.id !== undefined) {
      const { pageSize, pageIndex: currentPageIndex } = table.getState().pagination;
      const targetPageIndex = Math.floor(targetItemIndex / pageSize);

      const isItemOnCurrentPage = targetPageIndex === currentPageIndex;

      if (isItemOnCurrentPage) {
        const rowElement = document.getElementById(`translation-${targetItem.id}`);
        if (rowElement) {
          rowElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          console.warn(`Row 'translation-${targetItem.id}' not found in DOM even if on current page.`);
          alert(`Could not scroll to item. It might not be visible.`);
        }
      } else {
        setScrollToId(targetItem.id);
        table.setPageIndex(targetPageIndex);
      }
    } else {
      alert(`No translations found starting with the letter "${letter}".`);
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-gray-600">Loading translations...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-red-600">{error}</div>
      </div>
    );
  }

  return (
    <div className="flex basis-full flex-col overflow-hidden">
      <div className="w-full pt-8">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="mx-8 px-4 text-3xl font-bold">Translations - {apiKeyInfos?.app_name}</h1>
          <div className="flex flex-col items-start justify-start gap-4 px-4 md:flex-row">
            <Button
              onClick={() => setShowAddTranslationForm(true)}
              type="button"
              className="special-shadow bg-neo-pink hover:bg-neo-pink/90 focus:ring-neo-pink rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
              disabled={showAddTranslationForm}
            >
              + New translation
            </Button>
            <Button
              onClick={() => setShowMissingOnly(!showMissingOnly)}
              type="button"
              className="special-shadow focus:ring-neo-bg-neo-yellow bg-neo-yellow hover:bg-neo-yellow/90 -rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:opacity-50"
            >
              {showMissingOnly ? 'Show all translations' : 'Missing translations'}
            </Button>
            {availableNamespaces.length > 1 && (
              <select
                value={namespaceFilter}
                onChange={(e) => setNamespaceFilter(e.target.value)}
                className="special-shadow focus:ring-neo-blue rotate-1 transform rounded-md border border-gray-300 bg-white px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
                aria-label="Filter by namespace"
              >
                <option value="">All namespaces</option>
                {availableNamespaces.map((ns) => (
                  <option key={ns} value={ns}>
                    {ns}
                  </option>
                ))}
              </select>
            )}
            <select
              value={reviewFilter}
              onChange={(e) => setReviewFilter(e.target.value as ReviewFilter)}
              className="special-shadow focus:ring-neo-green -rotate-1 transform rounded-md border border-gray-300 bg-white px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
              aria-label="Filter by review"
            >
              <option value="all">Reviewed or not</option>
              <option value="unreviewed">To review</option>
              <option value="reviewed">Reviewed</option>
            </select>
            <select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as SortOrder)}
              className="special-shadow focus:ring-neo-blue rotate-1 transform rounded-md border border-gray-300 bg-white px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
              aria-label="Sort"
            >
              <option value="alpha">A to Z</option>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
            <Button
              onClick={() => {
                setReviewIndex(0);
                setReviewMode(!reviewMode);
              }}
              type="button"
              className="special-shadow bg-neo-green hover:bg-neo-green/90 focus:ring-neo-green -rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
            >
              {reviewMode ? 'Back to the table' : 'Review one by one'}
            </Button>
            <Button
              onClick={() => setShowTeamManagementModal(true)}
              type="button"
              className="special-shadow bg-neo-blue hover:bg-neo-blue/90 focus:ring-neo-blue rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
              disabled={showTeamManagementModal}
            >
              Manage Team
            </Button>
            <Button
              onClick={() => setShowLanguagesModal(true)}
              type="button"
              className="special-shadow bg-neo-green hover:bg-neo-green/90 focus:ring-neo-green -rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
              disabled={showLanguagesModal}
            >
              Languages
            </Button>
            <Button
              onClick={() => setShowMcpCard(!showMcpCard)}
              type="button"
              className="special-shadow bg-neo-pink hover:bg-neo-pink/90 focus:ring-neo-pink rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
            >
              {showMcpCard ? 'Hide agent setup' : 'Use from your agent'}
            </Button>
            <Button
              onClick={handleExportJson}
              type="button"
              className="special-shadow bg-neo-yellow hover:bg-neo-yellow/90 focus:ring-neo-yellow -rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
            >
              Export JSON
            </Button>
            {/* <Button
              onClick={() => setShowTeamManagementModal(true)}
              type="button"
              className="special-shadow focus:ring-neo-bg-neo-green bg-neo-green hover:bg-neo-green/90 -rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:opacity-50"
              disabled={showTeamManagementModal}
            >
              Used in the last 30 days
            </Button> */}
          </div>
          <p className="mx-8 px-4 text-sm text-gray-600">
            {translations.length} translations
            <br />
            <span data-testid="review-progress">
              {reviewStats.done} of {reviewStats.reviewable} rows reviewed
            </span>
            <br />
            API key:{' '}
            <button
              type="button"
              className="font-bold"
              onClick={() => {
                navigator.clipboard.writeText(apiKeyInfos?.key || '');
                alert('API key copied to clipboard');
              }}
            >
              {apiKeyInfos?.key}
            </button>
          </p>
        </div>

        <ProjectError error={reviewError} className="mb-4 px-8 text-sm text-red-600" />

        {showMcpCard && (
          <div className="mb-6 px-8">
            <McpCard />
          </div>
        )}

        {showAddTranslationForm && (
          <div className="px-8">
            <AddTranslationForm
              apiKey={key}
              primaryLanguage={primaryLanguage}
              supportedLanguages={supportedLanguages}
              onTranslationAdded={handleTranslationAdded}
              onCancel={() => setShowAddTranslationForm(false)}
            />
          </div>
        )}

        <LanguagesModal
          apiKey={key}
          show={showLanguagesModal}
          onClose={() => setShowLanguagesModal(false)}
          // A refetch, not a local merge: the primary language is settable while the
          // project is empty, and it decides which rows the list even contains — and which
          // language each column shows.
          onSaved={() => fetchTranslations()}
        />

        {apiKeyInfos && (
          // Removed px-8 from here, modal will handle its own padding and positioning
          <TeamManagementModal
            apiKey={key}
            projectOwnerEmail={apiKeyInfos.email || ''}
            // currentUserEmail={/* Pass current user's email here if available globally or from auth context */}
            onClose={() => setShowTeamManagementModal(false)}
            show={showTeamManagementModal}
          />
        )}

        {!isLoading && !reviewMode && translations.length > 0 && (
          <div className="mb-4 px-8">
            <AlphabetNav onLetterClick={handleLetterClick} />
          </div>
        )}
      </div>
      {reviewMode ? (
        <div className="flex-1 overflow-y-auto pb-8">
          <ReviewPanel
            row={reviewQueue[safeReviewIndex]}
            index={safeReviewIndex}
            total={reviewQueue.length}
            primaryLanguage={primaryLanguage}
            supportedLanguages={supportedLanguages}
            apiKey={key}
            review={reviewHandlers}
            onPrevious={() => setReviewIndex(Math.max(0, safeReviewIndex - 1))}
            onSkip={() => setReviewIndex(Math.min(reviewQueue.length - 1, safeReviewIndex + 1))}
            onExit={() => setReviewMode(false)}
          />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto pb-8">
          <div className="flex-1 overflow-x-auto px-8">
            <table className="w-max table-fixed border border-gray-200 bg-white">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    <th className="w-12 border-b border-gray-200 bg-gray-50 px-2 py-2"></th>
                    {headerGroup.headers.map((header) => (
                      <th
                        key={header.id}
                        className="w-96 border-b border-gray-200 bg-gray-50 px-4 py-2 text-left align-top"
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <TableRow key={row.id} row={row} onDelete={handleDeleteTranslation} />
                ))}
              </tbody>
            </table>
          </div>

          {!!table.getPageCount() && table.getPageCount() > 1 && (
            <div className="mt-4 flex flex-col items-center justify-between gap-4 px-8 md:flex-row">
              <div className="flex items-center gap-2">
                <button
                  className="special-shadow bg-neo-blue hover:bg-neo-blue/90 focus:ring-neo-blue rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
                  onClick={() => table.previousPage()}
                  disabled={!table.getCanPreviousPage()}
                >
                  Previous
                </button>
                <button
                  className="special-shadow bg-neo-blue hover:bg-neo-blue/90 focus:ring-neo-blue -rotate-1 transform px-4 py-2 font-medium text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
                  onClick={() => table.nextPage()}
                  disabled={!table.getCanNextPage()}
                >
                  Next
                </button>
              </div>
              <span className="text-sm text-gray-600">
                Page {table.getState().pagination.pageIndex + 1} of {table.getPageCount()}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
