"use client";

import { useEffect } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Card, GhostButton, PrimaryButton } from "@/components/shared";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <Card className="mx-auto mt-10 max-w-md text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-red-500/10 text-red-500">
        <AlertTriangle className="h-6 w-6" aria-hidden />
      </span>
      <h1 className="mt-4 text-xl font-semibold">Something hiccuped</h1>
      <p className="mt-2 text-sm text-[#6B7189] dark:text-[#8A90AB]">
        The page hit an unexpected error. Retrying usually helps — your workflows and run history are safe in the database.
      </p>
      <div className="mt-4 flex items-center justify-center gap-2">
        <PrimaryButton onClick={() => reset()}>
          <RotateCcw className="h-4 w-4" aria-hidden /> Try again
        </PrimaryButton>
        <GhostButton onClick={() => reset()}>Reload section</GhostButton>
      </div>
    </Card>
  );
}
