"use client";

import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { KIND_INFO, KIND_ORDER, type CategoryKind } from "@/lib/category-descriptions";
import { resolvedCategoryKind } from "@/lib/category-kind";
import { parentPostPolicy } from "@/lib/qbo/parent-post";
import { cn } from "@/lib/utils";

export type PickerCategory = {
  id: string;
  full_path: string;
  kind?: string | null;
  hasChildren?: boolean;
  allowParentPost?: boolean;
  qboAccount?: string | null;
};

type CategorySearchSelectProps = {
  id: string;
  label?: string;
  categories: PickerCategory[];
  value: string | null;
  onChange: (categoryId: string | null) => void;
  /** #9: when set, shows a "Category guide" link to /categories for this entity (opens in a new tab). */
  entitySlug?: string;
};

export function CategorySearchSelect({
  id,
  label = "Category (GBSL)",
  categories,
  value,
  onChange,
  entitySlug,
}: CategorySearchSelectProps) {
  const [query, setQuery] = useState("");

  const selectedCategory = categories.find((category) => category.id === value);
  const selectedPolicy = selectedCategory
    ? parentPostPolicy({
        hasChildren: Boolean(selectedCategory.hasChildren),
        allowParentPost: Boolean(selectedCategory.allowParentPost),
      })
    : "ok";

  const filteredCategories = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return categories;
    }

    return categories.filter((category) => category.full_path.toLowerCase().includes(normalizedQuery));
  }, [categories, query]);

  const showUnclassified =
    !query.trim() || "unclassified".includes(query.trim().toLowerCase());

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <a
          href={entitySlug ? `/categories?entity=${entitySlug}` : "/categories"}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          Category guide ↗
        </a>
      </div>

      {selectedCategory ? (
        <p className="text-sm">
          <span className="text-muted-foreground">Selected:</span> {selectedCategory.full_path}
          {selectedPolicy === "warn" ? (
            <span className="mt-1 block text-xs text-amber-800 dark:text-amber-300">
              This parent rolls up to {selectedCategory.qboAccount || "its QuickBooks account"}. Posting here is allowed.
            </span>
          ) : null}
          {selectedPolicy === "block" ? (
            <span className="mt-1 block text-xs text-destructive">
              This parent has sub-accounts. Pick a child unless you change its QuickBooks mapping.
            </span>
          ) : null}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">Selected: Unclassified</p>
      )}

      <Input
        id={id}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search categories…"
        autoComplete="off"
      />

      <div
        role="listbox"
        aria-label="Category options"
        className="max-h-48 overflow-y-auto rounded-md border border-border bg-background p-1"
      >
        {showUnclassified ? (
          <button
            type="button"
            role="option"
            aria-selected={value === null}
            onClick={() => onChange(null)}
            className={cn(
              "flex w-full rounded-sm px-2 py-2 text-left text-sm hover:bg-accent",
              value === null && "bg-accent/60 font-medium",
            )}
          >
            Unclassified
          </button>
        ) : null}

        {filteredCategories.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">No categories match “{query.trim()}”.</p>
        ) : (
          KIND_ORDER.filter((kind) => kind !== "unclassified").map((kind) => {
            const group = filteredCategories.filter(
              (category) => resolvedCategoryKind(category.full_path, category.kind) === kind,
            );
            if (group.length === 0) return null;
            return (
              <div key={kind} role="group" aria-label={KIND_INFO[kind as CategoryKind].label}>
                <p className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {KIND_INFO[kind as CategoryKind].label}
                </p>
                {group.map((category) => {
                  const isSelected = value === category.id;
                  const policy = parentPostPolicy({
                    hasChildren: Boolean(category.hasChildren),
                    allowParentPost: Boolean(category.allowParentPost),
                  });
                  const blocked = policy === "block";
                  return (
                    <button
                      key={category.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={blocked}
                      disabled={blocked}
                      onClick={() => onChange(category.id)}
                      className={cn(
                        "flex w-full flex-col rounded-sm px-2 py-2 text-left text-sm hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60",
                        isSelected && "bg-accent/60 font-medium",
                      )}
                    >
                      <span>{category.full_path}</span>
                      {blocked ? (
                        <span className="text-xs text-muted-foreground">Has sub-accounts. Pick a child.</span>
                      ) : policy === "warn" ? (
                        <span className="text-xs text-muted-foreground">
                          Rolls up to {category.qboAccount || "QuickBooks"}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
