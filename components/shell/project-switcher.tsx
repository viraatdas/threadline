"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { setProjectAction } from "@/app/(app)/actions";
import { Select } from "@/components/ui";

export interface ProjectChoice {
  current: string | null;
  projects: { id: string; name: string }[];
}

// The product being worked on. Prospects, People, Campaigns and Find show its
// view; people and companies are shared, so anyone in another project says so.
export function ProjectSwitcher({ current, projects, className }: ProjectChoice & { className?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (!projects.length) return null;
  const choose = (value: string) =>
    startTransition(async () => {
      const result = await setProjectAction(value);
      if (!result.ok) return void toast.error(result.error);
      router.refresh();
    });
  return (
    <Select
      aria-label="Project"
      value={current ?? "all"}
      disabled={pending || projects.length < 2}
      onChange={(event) => choose(event.target.value)}
      className={className}
    >
      {projects.map((project) => (
        <option key={project.id} value={project.id}>
          {project.name}
        </option>
      ))}
      {projects.length > 1 ? <option value="all">All projects</option> : null}
    </Select>
  );
}
