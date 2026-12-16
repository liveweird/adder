import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { NavSection } from "../utils/navigation";
import { guides, tutorialAtPath } from "./definitions";

type Surface =
  | { kind: "library" }
  | { kind: "guide"; guide: keyof typeof guides; destination?: string };

/** Keeps the launcher, library and walkthrough in one session, even when the library opens another page. */
export function useTutorials(sections: readonly NavSection[]) {
  const { pathname, key } = useLocation();
  const navigate = useNavigate();
  const [surface, setSurface] = useState<Surface | null>(null);
  const [locationKey, setLocationKey] = useState(key);
  const origin = useRef<HTMLElement | null>(null);
  const current = tutorialAtPath(pathname, sections);

  // Only the navigation requested by the library may carry a guide onto another history entry.
  if (locationKey !== key) {
    setLocationKey(key);
    setSurface(surface?.kind === "guide" && surface.destination === pathname
      ? { kind: "guide", guide: surface.guide }
      : null);
  } else if (surface?.kind === "guide" && !surface.destination && surface.guide !== "app" && surface.guide !== current) {
    setSurface(null);
  }

  useLayoutEffect(() => {
    if (surface !== null || !origin.current) return;
    origin.current.focus({ preventScroll: true });
    origin.current = null;
  }, [surface]);

  const browse = useCallback(() => setSurface({ kind: "library" }), []);
  const close = useCallback(() => setSurface(null), []);

  function openLibrary(trigger: HTMLElement | null) {
    origin.current = trigger;
    browse();
  }

  function openCurrent(trigger: HTMLButtonElement) {
    origin.current = trigger;
    setSurface(current ? { kind: "guide", guide: current } : { kind: "library" });
  }

  function startAt(to: string) {
    const guide = tutorialAtPath(to, sections);
    if (!guide) return;
    const destination = pathname === to ? undefined : to;
    setSurface({ kind: "guide", guide, destination });
    if (destination) void navigate(destination);
  }

  return {
    pathname,
    current: current !== undefined,
    open: surface !== null,
    libraryOpen: surface?.kind === "library",
    steps: surface?.kind === "guide" && !surface.destination ? guides[surface.guide] : undefined,
    openCurrent,
    openLibrary,
    browse,
    startAt,
    startApp: () => setSurface({ kind: "guide", guide: "app" }),
    close,
  };
}
