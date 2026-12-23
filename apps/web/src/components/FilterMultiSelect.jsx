import { useId, useMemo, useState } from "react";
import { Building2, FolderClosed, Search, UserRound, Users } from "lucide-react";
import { Avatar } from "./UI.jsx";

/**
 * A searchable selection list with optional single-select radio semantics.
 * Unlike a native multiple select,
 * selecting another row never clears earlier selections or requires Ctrl/Cmd.
 *
 * Controlled values and onToggle keep all existing filter logic in the parent.
 */
export default function FilterMultiSelect({
  label,
  options,
  values,
  onToggle,
  kind = "person",
  disabled = false,
  maxSelections = Infinity,
  single = false,
  searchLabel = `Search ${label.toLowerCase()}`,
  searchPlaceholder = `Search ${label.toLowerCase()}...`,
  listLabel = label,
  listState = null,
  emptyMessage = () => "No matches found",
}) {
  const [search, setSearch] = useState("");
  const listId = useId();
  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return needle
      ? options.filter((option) =>
          [option.label, ...(option.searchTerms || [])].some((value) =>
            value?.toLocaleLowerCase().includes(needle),
          ),
        )
      : options;
  }, [options, search]);
  const Icon = kind === "department"
    ? Building2
    : kind === "group"
      ? FolderClosed
      : UserRound;

  return (
    <fieldset className="filter-multiselect" disabled={disabled}>
      <legend className="filter-multiselect-heading">{label}</legend>
      <div className="filter-multiselect-panel">
        <label className="filter-multiselect-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label={searchLabel}
            placeholder={searchPlaceholder}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            autoComplete="off"
          />
        </label>
        <div className="filter-multiselect-options" id={listId} role={single ? "radiogroup" : "group"} aria-label={listLabel}>
          {listState ? (typeof listState === "string" ? <p className="filter-multiselect-empty">{listState}</p> : listState) : filtered.length ? filtered.map((option) => {
            const selected = values.includes(option.value);
            const optionKind = option.kind || kind;
            const RowIcon = optionKind === "conversation" ? Users : Icon;
            return (
              <label
                key={option.value}
                className={`filter-multiselect-option ${selected ? "is-selected" : ""}`}
              >
                {optionKind === "person" && option.userId ? (
                  <Avatar
                    small
                    name={option.label}
                    userId={option.userId}
                    photoUrl={option.photoUrl}
                    className="filter-multiselect-avatar"
                  />
                ) : (
                  <span className="filter-multiselect-icon" aria-hidden="true">
                    <RowIcon size={16} strokeWidth={1.8} />
                  </span>
                )}
                <span className="filter-multiselect-name" title={option.label}>
                  {option.label}
                </span>
                <input
                  type={single ? "radio" : "checkbox"}
                  name={single ? listId : undefined}
                  className={single ? "filter-multiselect-radio" : undefined}
                  aria-label={`${label}: ${option.label}`}
                  checked={selected}
                  disabled={!single && !selected && values.length >= maxSelections}
                  onChange={() => onToggle(option.value)}
                />
              </label>
            );
          }) : (
            <p className="filter-multiselect-empty">{emptyMessage(search.trim())}</p>
          )}
        </div>
      </div>
    </fieldset>
  );
}
