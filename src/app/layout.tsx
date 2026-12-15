import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "FlowPilot — Workflow Automation",
  description: "Run multi-step business workflows with real persistence, retries, history and resume.",
};

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/workflows", label: "Workflows" },
  { href: "/runs", label: "Runs" },
];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#F6F7FB] text-[#0F1222] antialiased dark:bg-[#0B0D17] dark:text-[#EDEFF7]">
        <div className="flex min-h-screen">
          <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col border-r border-[#E7E9F2] bg-white p-5 dark:border-[#23283F] dark:bg-[#12152A] md:flex">
            <Link href="/" className="mb-8 flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#6366F1] to-[#8B5CF6] text-sm font-bold text-white">
                F
              </span>
              <span className="text-base font-semibold">FlowPilot</span>
            </Link>
            <nav className="flex flex-col gap-1 text-sm" aria-label="Main">
              {NAV.map((n) => (
                <Link
                  key={n.href}
                  href={n.href}
                  className="rounded-xl px-3 py-2 text-[#6B7189] transition hover:bg-[#6366F1]/10 hover:text-[#0F1222] dark:text-[#8A90AB] dark:hover:text-[#EDEFF7]"
                >
                  {n.label}
                </Link>
              ))}
            </nav>
            <div className="mt-auto space-y-3 text-xs text-[#6B7189] dark:text-[#8A90AB]">
              <span className="inline-flex items-center rounded-full bg-[#6366F1]/10 px-2.5 py-1 font-medium text-[#6366F1]">
                Demo mode
              </span>
              <p>Outbox messages are simulated — no real messages are sent.</p>
            </div>
          </aside>
          <main className="min-w-0 flex-1 p-6 md:p-8">
            <header className="mb-6 flex items-center justify-between gap-4 md:hidden">
              <Link href="/" className="font-semibold">
                FlowPilot
              </Link>
              <nav className="flex gap-3 text-sm">
                {NAV.map((n) => (
                  <Link key={n.href} href={n.href}>
                    {n.label}
                  </Link>
                ))}
              </nav>
            </header>
            {children}
          </main>
        </div>
      </body>
    </html>
  );
}
