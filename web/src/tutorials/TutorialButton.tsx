import { ActionIcon, Tooltip } from "@mantine/core";
import { IconHelpCircle } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";

export default function TutorialButton({ current, onOpen }: { current: boolean; onOpen: (trigger: HTMLButtonElement) => void }) {
  const { t } = useTranslation();
  const label = t(current ? "tutorials.launch" : "tutorials.label");
  return (
    <Tooltip label={label} events={{ hover: true, focus: true, touch: false }} withinPortal>
      <ActionIcon size={36} aria-label={label} aria-haspopup="dialog" onClick={(event) => onOpen(event.currentTarget)}>
        <IconHelpCircle size={20} stroke={1.65} aria-hidden="true" />
      </ActionIcon>
    </Tooltip>
  );
}
