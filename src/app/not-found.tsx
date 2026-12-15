import Link from "next/link";
import { Compass } from "lucide-react";
import { Card } from "@/components/shared";

export default function NotFound() {
  return (
    <Card className="mx-auto mt-10 max-w-md text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#6366F1]/10 text-[#6366F1]">
        <Compass className="h-6 w-6" aria-hidden />
      </span>
      <h1 className="mt-4 text-xl font-semibold">This page wandered off the flow</h1>
      <p className="mt-2 text-sm text-[#6B7189] dark:text-[#8A90AB]">
        The page you asked for doesn’t exist — but a healthy dashboard does.
      </p>
      <Link
        href="/"
        className="mt-4 inline-flex items-center rounded-xl bg-gradient-to-r from-[#6366F1] to-[#8B5CF6] px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:opacity-90"
      >
        Back to Dashboard
      </Link>
    </Card>
  );
}
