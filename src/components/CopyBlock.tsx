"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "./shared";

/** Read-only code block with a copy button (used by the docs page examples). */
export function CopyBlock({ code, title }: { code: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-xl border border-[#23283F]">
      <div className="flex items-center justify-between bg-[#171B31] px-4 py-2">
        <span className="font-mono text-xs text-[#9AA1BD]">{title ?? "json"}</span>
        <button
          type="button"
          aria-label="Copy code"
          onClick={async () => {
            if (await copyText(code)) {
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-[#9AA1BD] transition hover:bg-white/10 hover:text-white"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-green-400" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto bg-[#0F1222] p-4 font-mono text-xs leading-relaxed text-[#EDEFF7]">{code}</pre>
    </div>
  );
}
