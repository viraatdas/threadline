"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { deleteCategoryAction, saveCategoryAction } from "@/app/(app)/actions";
import { Button, Empty, Field, Input, Section, Select, Status, Textarea, relativeTime } from "@/components/ui";
import type { CategoryData, CategoryRow } from "@/lib/queries";

type Stats = CategoryRow["stats"];
type Option = { id: string; name: string };

// A project's categories, each with its counts, plus the companies not filed
// in any category.
export function CategoryList({
  projectId,
  categories,
  unassigned,
  campaigns,
}: {
  projectId: string;
  categories: CategoryRow[];
  unassigned: Stats;
  campaigns: Option[];
}) {
  const [creating, setCreating] = useState(categories.length === 0);
  return (
    <Section
      title={`Categories (${categories.length})`}
      description="Each category is one kind of company this project sells to. Give one an audience and the hourly job keeps it stocked with researched, sized-up companies and their people."
      action={
        !creating ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden="true" />
            New category
          </Button>
        ) : null
      }
    >
      {creating ? (
        <div className="mb-6 rounded-[8px] border border-line p-4">
          <CategoryEditor projectId={projectId} campaigns={campaigns} onDone={() => setCreating(false)} />
        </div>
      ) : null}

      {categories.length ? (
        <ul className="divide-y divide-line border-y border-line">
          {categories.map((category) => (
            <li key={category.id} className="flex flex-col gap-4 py-5 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0 max-w-2xl">
                <h3 className="flex items-center gap-3 text-[15px] font-semibold">
                  <Link href={`/categories/${category.id}`} className="hover:underline">
                    {category.name}
                  </Link>
                  {!category.active ? <Status>paused</Status> : null}
                </h3>
                {category.description ? <p className="mt-1 line-clamp-2 text-[13px] leading-6 text-ink-muted">{category.description}</p> : null}
                <p className="mt-1 text-[12px] text-ink-faint">{sourcingLine(category)}</p>
              </div>
              <StatGrid stats={category.stats} />
            </li>
          ))}
          {unassigned.companies ? (
            <li className="flex flex-col gap-4 py-5 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <Link href="/prospects?category=none" className="text-[14px] font-medium hover:underline">
                  No category
                </Link>
                <p className="text-[12px] text-ink-faint">Companies from Find, X and imports that aren&apos;t filed yet. Select them there and Move.</p>
              </div>
              <StatGrid stats={unassigned} />
            </li>
          ) : null}
        </ul>
      ) : creating ? null : (
        <Empty>No categories yet. Create one to group prospects by the kind of company they are.</Empty>
      )}
    </Section>
  );
}

export function sourcingLine(category: { audience: string | null; active: boolean; sourcedAt: string | null; campaign: Option | null }) {
  const sourcing = category.audience
    ? `Sources YC companies matching “${category.audience}”${category.active ? (category.sourcedAt ? `, last ${relativeTime(category.sourcedAt)}` : ", first run within the hour") : " (paused)"}`
    : "No audience: add companies from Find or move them here";
  return `${sourcing} · Sequence: ${category.campaign?.name ?? "none set"}`;
}

export function StatGrid({ stats }: { stats: Stats }) {
  return (
    <dl className="grid shrink-0 grid-cols-5 gap-4 text-right text-[12px] text-ink-muted">
      {(
        [
          ["Companies", stats.companies],
          ["Fit 60+", stats.goodFit],
          ["With people", stats.withPeople],
          ["Contacted", stats.contacted],
          ["Replied", stats.replied],
        ] as const
      ).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="text-[16px] font-semibold text-ink tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CategoryEditor({
  projectId,
  category,
  campaigns,
  onDone,
}: {
  projectId: string | null;
  category?: CategoryData;
  campaigns: Option[];
  onDone: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [form, setForm] = useState({
    name: category?.name ?? "",
    description: category?.description ?? "",
    audience: category?.audience ?? "",
    campaignId: category?.campaign?.id ?? campaigns[0]?.id ?? "",
    active: category?.active ?? true,
  });

  const save = () =>
    startTransition(async () => {
      const result = await saveCategoryAction({ ...form, projectId, ...(category ? { id: category.id } : {}) });
      if (!result.ok) return void toast.error(result.error);
      toast.success(category ? "Saved" : "Category created");
      onDone();
      if (category) router.refresh();
      else router.push(`/categories/${result.data}`);
    });

  const remove = () =>
    startTransition(async () => {
      if (!category) return;
      const result = await deleteCategoryAction(category.id);
      if (!result.ok) return void toast.error(result.error);
      toast.success("Category deleted. Its companies are under No category.");
      router.push(projectId ? `/projects/${projectId}` : "/projects");
    });

  return (
    <form
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Field label="Name">
        <Input value={form.name} required maxLength={120} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="iOS teams on GitHub Actions" />
      </Field>
      <Field label="Who it's for" hint="Optional. What these companies have in common and why they'd want Offstage.">
        <Textarea rows={2} value={form.description} maxLength={1000} onChange={(event) => setForm({ ...form, description: event.target.value })} />
      </Field>
      <Field
        label="Audience"
        hint="Optional. YC directory phrases, comma-separated, matched against each company's description, industry and tags. Once a day the hourly job adds new matches here, researches them, and looks up size, funding and people for good fits. It never enrolls anyone."
      >
        <Input value={form.audience} maxLength={500} onChange={(event) => setForm({ ...form, audience: event.target.value })} placeholder="ios, mobile app, react native" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label="Sequence" hint="The campaign Enroll picks by default for this category.">
          <Select value={form.campaignId} onChange={(event) => setForm({ ...form, campaignId: event.target.value })}>
            <option value="">None</option>
            {campaigns.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.name}
              </option>
            ))}
          </Select>
        </Field>
        <label className="flex h-9 items-center gap-2 text-[13px]">
          <input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} className="accent-[var(--accent)]" />
          Keep sourcing
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {category ? "Save" : "Create category"}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={onDone}>
          Cancel
        </Button>
        {category ? (
          confirmDelete ? (
            <Button variant="danger" disabled={pending} onClick={remove}>
              Delete “{category.name}”
            </Button>
          ) : (
            <Button variant="ghost" disabled={pending} onClick={() => setConfirmDelete(true)}>
              Delete category
            </Button>
          )
        ) : null}
      </div>
    </form>
  );
}
