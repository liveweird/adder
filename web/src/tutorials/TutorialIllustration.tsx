import {
  IconArrowRight, IconBell, IconBookmark, IconChartDots, IconCircleCheck, IconDoorEnter, IconEye,
  IconFolder, IconHome2, IconLock, IconMessage, IconMessagePlus, IconMessages, IconSearch, IconUserCheck,
  IconUsers, type Icon,
} from "@tabler/icons-react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import classes from "./TutorialIllustration.module.css";

type Item = { label: ParseKeys; icon?: Icon; detail?: ParseKeys; example?: string };
type Diagram = { layout: "cards" | "flow" | "rows"; items: readonly Item[] };

const diagrams = {
  workspace: {
    layout: "cards",
    items: [
      { label: "appShell.nav.home", icon: IconHome2 },
      { label: "appShell.section.rooms", icon: IconMessages },
      { label: "appShell.nav.search", icon: IconSearch },
    ],
  },
  home: {
    layout: "cards",
    items: [
      { label: "home.quotes.title", icon: IconMessage },
      { label: "home.ownedThreads.title", icon: IconUserCheck },
      { label: "home.watchedThreads.title", icon: IconEye },
      { label: "home.rooms.title", icon: IconDoorEnter },
    ],
  },
  conversation: {
    layout: "flow",
    items: [
      { label: "rooms.tabs.home", icon: IconMessages },
      { label: "threads.composer.label", icon: IconMessagePlus },
      { label: "threads.watch.thread", icon: IconBell },
    ],
  },
  organization: {
    layout: "flow",
    items: [
      { label: "rooms.organization.createGroup", icon: IconFolder },
      { label: "rooms.organization.moveToGroup", icon: IconArrowRight },
      { label: "rooms.organization.save", icon: IconCircleCheck },
    ],
  },
  workflow: {
    layout: "flow",
    items: [
      { label: "workflows.statuses.initial", icon: IconBookmark },
      { label: "threads.status.change", icon: IconChartDots },
      { label: "threads.status.closeConfirm", icon: IconCircleCheck },
    ],
  },
  access: {
    layout: "rows",
    items: [
      { label: "rooms.access.PUBLIC.label", icon: IconDoorEnter, detail: "rooms.access.PUBLIC.description" },
      { label: "rooms.access.RESTRICTED_VISIBLE.label", icon: IconUsers, detail: "rooms.access.RESTRICTED_VISIBLE.description" },
      { label: "rooms.access.RESTRICTED_HIDDEN.label", icon: IconLock, detail: "rooms.access.RESTRICTED_HIDDEN.description" },
    ],
  },
  search: {
    layout: "rows",
    items: [
      { label: "search.syntax.operators.status", example: "status:investigating" },
      { label: "search.syntax.operators.hashtag", example: "hashtag:incident" },
      { label: "search.syntax.operators.link", example: "has:link" },
    ],
  },
} satisfies Record<string, Diagram>;

export type TutorialIllustrationKind = keyof typeof diagrams;

export default function TutorialIllustration({ kind }: { kind: TutorialIllustrationKind }) {
  const { t } = useTranslation();
  const { layout, items }: Diagram = diagrams[kind];
  const List = layout === "flow" ? "ol" : "ul";
  return (
    <figure className={classes.figure}>
      <List className={classes[layout]} role="list">
        {items.map(({ label, detail, example, icon: Graphic }) => (
          <li key={label} className={classes.item}>
            {Graphic && <Graphic className={classes.icon} size={19} stroke={1.6} aria-hidden="true" />}
            <div className={classes.words}>
              {example && <code>{example}</code>}
              <span>{t(label)}</span>
              {detail && <span className={classes.detail}>{t(detail)}</span>}
            </div>
          </li>
        ))}
      </List>
    </figure>
  );
}
