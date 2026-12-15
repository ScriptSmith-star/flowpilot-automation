"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BookOpen, LayoutDashboard, Mail, Moon, Play, RotateCcw, Sun, Workflow, Zap } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { postJson } from "./shared";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/workflows", label: "Workflows", icon: Workflow },
  { href: "/runs", label: "Runs", icon: Play },
  { href: "/outbox", label: "Outbox", icon: Mail },
  { href: "/docs", label: "Docs", icon: BookOpen },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#6366F1] to-[#8B5CF6] text-white shadow-sm">
        {/* Flow mark: two lanes merging into one — the app in one glyph. */}
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
          <path d="M4 7h5a3 3 0 0 1 3 3v1a3 3 0 0 0 3 3h5" />
          <path d="M4 17h5a3 3 0 0 0 3-3" opacity=".65" />
          <circle cx="4" cy="7" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      </span>
      <span className="text-base font-semibold tracking-tight">FlowPilot</span>
    </span>
  );
}

function subscribeDark(onChange: () => void): () => void {
  const obs = new MutationObserver(onChange);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => obs.disconnect();
}

function ThemeToggle() {
  // Hydration-safe read of the <html> class (set by the inline theme script).
  const dark = useSyncExternalStore(
    subscribeDark,
    () => document.documentElement.classList.contains("dark"),
    () => false,
  );
  function toggle() {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("flowpilot-theme", next ? "dark" : "light");
    } catch {
      /* private mode — theme just won't persist */
    }
  }
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#E7E9F2] text-[#6B7189] transition hover:text-[#0F1222] dark:border-[#23283F] dark:text-[#8A90AB] dark:hover:text-white"
    >
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

export function Sidebar({ demoMode }: { demoMode: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);

  async function resetDemo() {
    setResetting(true);
    setResetMsg(null);
    try {
      await postJson("/api/admin/reset-demo", {});
      setResetMsg("Demo data reset.");
      router.refresh();
    } catch (err) {
      setResetMsg(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setResetting(false);
    }
  }

  const navLinks = (onDark = false) => (
    <nav className="flex flex-col gap-1 text-sm" aria-label="Main">
      {NAV.map((n) => {
        const active = isActive(pathname, n.href);
        const Icon = n.icon;
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={`flex items-center gap-2.5 rounded-xl px-3 py-2 transition ${
              active
                ? "bg-[#6366F1]/10 font-medium text-[#4F46E5] dark:text-[#A5B4FC]"
                : onDark
                  ? "text-[#AAB] hover:bg-white/10 hover:text-white"
                  : "text-[#6B7189] hover:bg-[#6366F1]/10 hover:text-[#0F1222] dark:text-[#8A90AB] dark:hover:text-[#EDEFF7]"
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {n.label}
            {n.href === "/outbox" && (
              <span className="ml-auto rounded-full bg-[#6366F1]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#6366F1]">simulated</span>
            )}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col border-r border-[#E7E9F2] bg-white/90 p-5 backdrop-blur dark:border-[#23283F] dark:bg-[#12152A]/90 md:flex">
        <Link href="/" className="mb-8" aria-label="FlowPilot home">
          <Logo />
        </Link>
        {navLinks()}
        <div className="mt-auto space-y-3 text-xs leading-relaxed text-[#6B7189] dark:text-[#8A90AB]">
          <div className="flex items-center justify-between">
            {demoMode ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#6366F1]/10 px-2.5 py-1 font-medium text-[#6366F1]">
                <Zap className="h-3 w-3" aria-hidden /> Demo mode
              </span>
            ) : (
              <span />
            )}
            <ThemeToggle />
          </div>
          <p>Outbox messages are simulated — no real messages are sent.</p>
          {demoMode && (
            <div>
              <button
                type="button"
                onClick={resetDemo}
                disabled={resetting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E7E9F2] px-2.5 py-1.5 text-xs transition hover:border-[#6366F1] hover:text-[#6366F1] disabled:opacity-50 dark:border-[#23283F]"
              >
                <RotateCcw className="h-3 w-3" aria-hidden /> {resetting ? "Resetting…" : "Reset demo data"}
              </button>
              {resetMsg && <p className="mt-1.5" role="status">{resetMsg}</p>}
            </div>
          )}
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="mb-6 md:hidden">
        <div className="flex items-center justify-between gap-3">
          <Link href="/" aria-label="FlowPilot home">
            <Logo />
          </Link>
          <ThemeToggle />
        </div>
        <nav className="mt-4 flex gap-1 overflow-x-auto pb-1 text-sm" aria-label="Main">
          {NAV.map((n) => {
            const active = isActive(pathname, n.href);
            const Icon = n.icon;
            return (
              <Link
                key={n.href}
                href={n.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 transition ${
                  active ? "bg-[#6366F1] font-medium text-white" : "bg-[#6366F1]/10 text-[#6B7189] dark:text-[#8A90AB]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden />
                {n.label}
              </Link>
            );
          })}
        </nav>
      </header>
    </>
  );
}
