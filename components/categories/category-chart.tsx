"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createCategory, saveCategoryMapping, updateCategoryKind } from "@/lib/actions/qbo";
import { KIND_INFO, KIND_ORDER, type CategoryKind } from "@/lib/category-descriptions";
import { resolvedCategoryKind } from "@/lib/category-kind";
import type { CategoryPickerRow } from "@/lib/queries/review";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const EDITABLE_KINDS = KIND_ORDER.filter((kind) => kind !== "unclassified");

export function CategoryCreateForm({
  entityId,
  parents,
}: {
  entityId: string;
  parents: Array<{ id: string; full_path: string }>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CategoryKind>("expense");
  const [parentId, setParentId] = useState("");

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await createCategory({
        entityId,
        name,
        kind,
        parentId: parentId || null,
      });
      if ("error" in result && result.error) {
        setError(result.error);
        return;
      }
      setName("");
      router.refresh();
    });
  }

  return (
    <form aria-labelledby="new-category-heading" onSubmit={submit} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 id="new-category-heading" className="text-lg font-semibold">
        New category
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="new-category-name">Name</Label>
          <Input id="new-category-name" name="name" value={name} onChange={(event) => setName(event.target.value)} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="new-category-kind">Kind</Label>
          <select
            id="new-category-kind"
            name="kind"
            className="flex h-12 w-full rounded-md border border-border bg-card px-3 text-sm"
            value={kind}
            onChange={(event) => setKind(event.target.value as CategoryKind)}
          >
            {EDITABLE_KINDS.map((item) => (
              <option key={item} value={item}>
                {KIND_INFO[item].label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="new-category-parent">Parent</Label>
          <select
            id="new-category-parent"
            name="parent"
            className="flex h-12 w-full rounded-md border border-border bg-card px-3 text-sm"
            value={parentId}
            onChange={(event) => setParentId(event.target.value)}
          >
            <option value="">No parent</option>
            {parents.map((parent) => (
              <option key={parent.id} value={parent.id}>
                {parent.full_path}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Add category"}
      </Button>
    </form>
  );
}

export function CategoryMappingList({
  entityId,
  qboCompany,
  rows,
  descriptions,
}: {
  entityId: string;
  qboCompany: string | null;
  rows: CategoryPickerRow[];
  descriptions: Record<string, string | undefined>;
}) {
  const grouped = new Map<CategoryKind, CategoryPickerRow[]>();
  for (const row of rows) {
    const kind = resolvedCategoryKind(row.full_path, row.kind);
    const list = grouped.get(kind) ?? [];
    list.push(row);
    grouped.set(kind, list);
  }

  return (
    <div className="space-y-5">
      {KIND_ORDER.filter((kind) => grouped.has(kind)).map((kind) => (
        <section key={kind} aria-labelledby={`kind-${kind}`}>
          <h2 id={`kind-${kind}`} className="mb-2 text-lg font-semibold">
            {KIND_INFO[kind].label}
            <span className="ml-2 text-xs font-normal text-muted-foreground">{grouped.get(kind)!.length}</span>
          </h2>
          <ul className="space-y-2">
            {grouped.get(kind)!.map((row) => (
              <li key={row.id}>
                <CategoryMappingRow
                  entityId={entityId}
                  qboCompany={qboCompany}
                  row={row}
                  description={descriptions[row.full_path]}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function CategoryMappingRow({
  entityId,
  qboCompany,
  row,
  description,
}: {
  entityId: string;
  qboCompany: string | null;
  row: CategoryPickerRow;
  description?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<CategoryKind>(resolvedCategoryKind(row.full_path, row.kind));
  const [status, setStatus] = useState(row.mappingStatus ?? "unmapped");
  const [account, setAccount] = useState(row.qboAccount ?? "");
  const [accountType, setAccountType] = useState("");
  const [allowParent, setAllowParent] = useState(row.allowParentPost);
  const unmapped = !row.mappingStatus || row.mappingStatus === "needs_accountant";

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const kindResult = await updateCategoryKind({ categoryId: row.id, kind });
      if ("error" in kindResult && kindResult.error) {
        setError(kindResult.error);
        return;
      }
      const clearing = status === "unmapped" && Boolean(row.mappingStatus);
      if (qboCompany && (status !== "unmapped" || clearing)) {
        if (status === "mapped" && !account.trim()) {
          setError("A mapped category needs a QuickBooks account name. Leave the status as Unmapped to save only the kind.");
          return;
        }
        const mapResult = await saveCategoryMapping({
          categoryId: row.id,
          entityId,
          qboCompany,
          qboAccountFullName: account,
          qboAccountType: accountType,
          status: status as "mapped" | "needs_accountant" | "skip_on_export" | "unmapped",
          allowParentPost: allowParent,
        });
        if ("error" in mapResult && mapResult.error) {
          setError(mapResult.error);
          return;
        }
      }
      router.refresh();
    });
  }

  return (
    <form
      onSubmit={save}
      className={`space-y-3 rounded-lg border p-3 ${unmapped && qboCompany ? "border-amber-400 bg-amber-50 dark:bg-amber-950/20" : "border-border bg-card"}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">{row.full_path}</p>
        {qboCompany && !row.mappingStatus ? (
          <span className="rounded bg-amber-200 px-1.5 py-0.5 text-xs font-medium text-amber-950">Unmapped</span>
        ) : null}
        {row.mappingStatus === "needs_accountant" ? (
          <span className="rounded bg-amber-200 px-1.5 py-0.5 text-xs font-medium text-amber-950">Needs accountant</span>
        ) : null}
        {row.mappingStatus === "skip_on_export" ? (
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Skip on export</span>
        ) : null}
      </div>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`kind-${row.id}`}>Kind</Label>
          <select
            id={`kind-${row.id}`}
            className="flex h-12 w-full rounded-md border border-border bg-card px-3 text-sm"
            value={kind}
            onChange={(event) => setKind(event.target.value as CategoryKind)}
          >
            {EDITABLE_KINDS.map((item) => (
              <option key={item} value={item}>
                {KIND_INFO[item].label}
              </option>
            ))}
          </select>
        </div>
        {qboCompany ? (
          <>
            <div className="space-y-1">
              <Label htmlFor={`status-${row.id}`}>QuickBooks status</Label>
              <select
                id={`status-${row.id}`}
                className="flex h-12 w-full rounded-md border border-border bg-card px-3 text-sm"
                value={status}
                onChange={(event) => setStatus(event.target.value)}
              >
                <option value="unmapped">Unmapped</option>
                <option value="mapped">Mapped</option>
                <option value="needs_accountant">Needs accountant</option>
                <option value="skip_on_export">Skip on export</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`qbo-${row.id}`}>QuickBooks account</Label>
              <Input id={`qbo-${row.id}`} value={account} onChange={(event) => setAccount(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`type-${row.id}`}>QuickBooks account type</Label>
              <Input
                id={`type-${row.id}`}
                value={accountType}
                placeholder="Expense, Equity, Liability…"
                onChange={(event) => setAccountType(event.target.value)}
              />
            </div>
            {row.hasChildren ? (
              <label className="flex min-h-12 items-center gap-2 text-sm sm:col-span-2">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={allowParent}
                  onChange={(event) => setAllowParent(event.target.checked)}
                />
                Allow posting to this parent (it is the QuickBooks account)
              </label>
            ) : null}
          </>
        ) : null}
      </div>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save category"}
      </Button>
    </form>
  );
}
