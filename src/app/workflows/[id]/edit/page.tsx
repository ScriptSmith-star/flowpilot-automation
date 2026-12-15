"use client";

import Link from "next/link";
import { use } from "react";
import useSWR from "swr";
import { WorkflowEditor, type WorkflowEditInitial } from "@/components/WorkflowEditor";
import { Card, Skeleton, fetcher } from "@/components/shared";

export default function EditWorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error } = useSWR<WorkflowEditInitial & { version: number }>(`/api/workflows/${id}`, fetcher);

  if (error) {
    return (
      <Card>
        <h1 className="text-xl font-semibold">Workflow not found</h1>
        <p className="mt-2 text-sm text-[#6B7189] dark:text-[#8A90AB]">
          No workflow with id <span className="font-mono">{id}</span> exists (it may have been deleted).
        </p>
        <Link href="/workflows" className="mt-3 inline-block text-sm text-[#6366F1] hover:underline">
          Back to workflows →
        </Link>
      </Card>
    );
  }
  if (!data) return <Skeleton className="h-96" />;
  return <WorkflowEditor initial={data} />;
}
