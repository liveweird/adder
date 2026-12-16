import type { ParseKeys } from "i18next";
import { IconFolder } from "@tabler/icons-react";
import { matchPath } from "react-router-dom";
import { CHANGELOG_NAV, homePath, ROOMS_SECTION, type NavSection } from "../utils/navigation";
import { isThreadListRoute, parseRoomId, roomOrganizationPath, roomsPath, searchPath } from "../utils/roomLinks";
import { tagsPath } from "../utils/tagLinks";
import { teamsPath } from "../utils/teamLinks";
import { usersPath } from "../utils/userLinks";
import { workflowTemplatesPath } from "../utils/workflowTemplateLinks";
import type { TutorialIllustrationKind } from "./TutorialIllustration";

export type TutorialStep = {
  title: ParseKeys;
  body: ParseKeys;
  target?: string;
  illustration?: TutorialIllustrationKind;
};

type GuideId = keyof typeof import("../locales/en/tutorials.json")["guides"];

function step<Group extends GuideId, Name extends keyof typeof import("../locales/en/tutorials.json")["guides"][Group] & string>(
  group: Group,
  name: Name,
  target?: string,
  illustration?: TutorialIllustrationKind,
): TutorialStep {
  // The group and step are paired against the canonical English resource.
  return {
    title: `tutorials.guides.${group}.${name}.title` as ParseKeys,
    body: `tutorials.guides.${group}.${name}.body` as ParseKeys,
    target,
    illustration,
  };
}

const HEADING = "page-heading";
const ROOM_TAB_HEADING = "room-tab-heading";

export const guides: Record<GuideId, readonly TutorialStep[]> = {
  app: [
    step("app", "overview", undefined, "workspace"),
    step("app", "navigation", "navigation"),
    step("app", "search", "search"),
    step("app", "account", "account"),
  ],
  home: [
    step("home", "overview", HEADING, "home"),
    step("home", "actions"),
  ],
  search: [
    step("search", "overview", HEADING),
    step("search", "actions", "search-syntax", "search"),
  ],
  rooms: [
    step("rooms", "overview", HEADING),
    step("rooms", "actions", undefined, "access"),
  ],
  organizeRooms: [
    step("organizeRooms", "overview", HEADING),
    step("organizeRooms", "actions", undefined, "organization"),
  ],
  room: [
    step("room", "overview", HEADING, "conversation"),
    step("room", "actions"),
  ],
  roomSearch: [
    step("roomSearch", "overview", ROOM_TAB_HEADING),
    step("roomSearch", "actions", "search-syntax", "search"),
  ],
  roomMembers: [
    step("roomMembers", "overview", ROOM_TAB_HEADING),
    step("roomMembers", "actions", undefined, "access"),
  ],
  roomWorkflow: [
    step("roomWorkflow", "overview", ROOM_TAB_HEADING),
    step("roomWorkflow", "actions", undefined, "workflow"),
  ],
  roomSettings: [
    step("roomSettings", "overview", ROOM_TAB_HEADING),
    step("roomSettings", "actions"),
  ],
  teams: [step("teams", "overview", HEADING), step("teams", "actions")],
  users: [step("users", "overview", HEADING), step("users", "actions")],
  workflowTemplates: [
    step("workflowTemplates", "overview", HEADING),
    step("workflowTemplates", "actions", undefined, "workflow"),
  ],
  tags: [step("tags", "overview", HEADING), step("tags", "actions")],
  featureFlags: [step("featureFlags", "overview", HEADING), step("featureFlags", "actions")],
  changelog: [step("changelog", "overview", HEADING), step("changelog", "actions")],
};

const sidebarGuides = new Map<string, GuideId>([
  [homePath, "home"],
  [searchPath, "search"],
  [roomsPath, "rooms"],
  [roomOrganizationPath, "organizeRooms"],
  [teamsPath, "teams"],
  [usersPath, "users"],
  [workflowTemplatesPath, "workflowTemplates"],
  [tagsPath, "tags"],
  ["/feature-flags", "featureFlags"],
  [CHANGELOG_NAV.to, "changelog"],
]);

export function tutorialSections(sections: readonly NavSection[]): NavSection[] {
  return sections.map((section) => {
    if (section.label === "appShell.section.overview") {
      return { ...section, items: [...section.items, CHANGELOG_NAV] };
    }
    if (section.label === ROOMS_SECTION) {
      return {
        ...section,
        items: [...section.items, { to: roomOrganizationPath, label: "rooms.organization.title", icon: IconFolder }],
      };
    }
    return section;
  });
}

const roomTabGuides: ReadonlyArray<readonly [string, GuideId]> = [
  ["search", "roomSearch"],
  ["members", "roomMembers"],
  ["workflow", "roomWorkflow"],
  ["settings", "roomSettings"],
];

export function tutorialAtPath(pathname: string, sections: readonly NavSection[]): GuideId | undefined {
  if (isThreadListRoute(pathname)) return "room";
  for (const [tab, guide] of roomTabGuides) {
    const match = matchPath(`${roomsPath}/:id/${tab}`, pathname);
    if (parseRoomId(match?.params.id) !== null) return guide;
  }
  const path = pathname.endsWith("/") && pathname !== homePath ? pathname.slice(0, -1) : pathname;
  const visible = sections.some(({ items }) => items.some(({ to }) => to === path));
  return visible ? sidebarGuides.get(path) : undefined;
}
