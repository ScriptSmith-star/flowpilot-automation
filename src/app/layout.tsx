import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Sidebar } from "@/components/Sidebar";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "FlowPilot — Workflow Automation", template: "%s · FlowPilot" },
  description:
    "Run multi-step business workflows with real persistence, retries, timeouts, error policies, run history and resume — fully offline demo.",
  icons: { icon: "/icon.svg" },
};

/** Runs before first paint so the saved/system theme applies without a flash. */
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("flowpilot-theme");if(t==="dark"||(!t&&window.matchMedia("(prefers-color-scheme: dark)").matches)){document.documentElement.classList.add("dark")}}catch(e){}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-[#F6F7FB] font-sans text-[#0F1222] antialiased dark:bg-[#0B0D17] dark:text-[#EDEFF7]">
        <div className="flex min-h-screen">
          <Sidebar demoMode={process.env.DEMO_MODE === "true"} />
          <main className="min-w-0 flex-1 p-5 md:p-8">{children}</main>
        </div>
      </body>
    </html>
  );
}
