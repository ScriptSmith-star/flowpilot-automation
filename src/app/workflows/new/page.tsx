import type { Metadata } from "next";
import { WorkflowEditor } from "@/components/WorkflowEditor";

export const metadata: Metadata = { title: "New workflow" };

export default function NewWorkflowPage() {
  return <WorkflowEditor />;
}
