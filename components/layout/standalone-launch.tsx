"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { standaloneCaptureLaunchTarget } from "@/lib/mobile-landing";

let launchHandled = false;

function isStandaloneApp(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

/** Sends an installed icon that still opens /capture over to Accounts, once per document load. */
export function StandaloneLaunch() {
  const router = useRouter();

  useEffect(() => {
    if (launchHandled) return;
    launchHandled = true;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    let path = window.location.pathname;
    if (nav?.name) {
      try {
        path = new URL(nav.name).pathname;
      } catch {
        path = window.location.pathname;
      }
    }
    const target = standaloneCaptureLaunchTarget({
      standalone: isStandaloneApp(),
      navigationPath: path,
      navigationType: nav?.type ?? "navigate",
    });
    if (target && window.location.pathname !== target) router.replace(target);
  }, [router]);

  return null;
}
