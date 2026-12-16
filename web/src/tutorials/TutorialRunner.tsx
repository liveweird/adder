import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { ActionIcon, Button, Group, Loader, Modal, Paper, Stack, Text, Title } from "@mantine/core";
import { useViewportSize } from "@mantine/hooks";
import { IconBooks, IconX } from "@tabler/icons-react";
import { Joyride, STATUS, type Step, type TooltipRenderProps } from "react-joyride";
import { useTranslation } from "react-i18next";
import type { TutorialStep } from "./definitions";
import TutorialIllustration, { type TutorialIllustrationKind } from "./TutorialIllustration";

const PAGE_READY_TIMEOUT_MS = 3_500;

function tourAnchors(name: string) {
  return [...document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)];
}

function visibleAnchor(name: string | undefined, pathname: string, viewport: { width: number; height: number }) {
  if (!name) return undefined;
  return tourAnchors(name).find((element) => {
    if (element.dataset.tourPath && element.dataset.tourPath !== pathname) return false;
    const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && right > 0 && left < viewport.width && bottom > 0 && top < viewport.height;
  });
}

/**
 * A library launch can navigate to a lazy route before mounting the runner. Only
 * guides whose first stop is that route's heading wait for its page chrome. Other
 * guides can start immediately, and a failed page load gets a centered fallback.
 */
function useTourReady(target: string | undefined, pathname: string) {
  const heading = target?.endsWith("-heading") ? target : undefined;
  const [ready, setReady] = useState(!heading);

  useEffect(() => {
    if (ready || !heading) return;
    const reveal = () => setReady(true);
    const check = () => {
      if (tourAnchors(heading).some((anchor) => anchor.dataset.tourPath === pathname)) reveal();
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    const timeout = window.setTimeout(reveal, PAGE_READY_TIMEOUT_MS);
    const frame = requestAnimationFrame(check);

    return () => {
      observer.disconnect();
      window.clearTimeout(timeout);
      cancelAnimationFrame(frame);
    };
  }, [heading, pathname, ready]);

  return ready;
}

function TutorialTooltip({
  step,
  index,
  size,
  isLastStep,
  backProps,
  primaryProps,
  tooltipProps,
  skipProps,
  onLibrary,
}: TooltipRenderProps & { onLibrary: () => void }) {
  const { t } = useTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const illustration = step.data as TutorialIllustrationKind | undefined;

  return (
    <Paper
      {...tooltipProps}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      p="md"
      radius="md"
      shadow="lg"
      withBorder
      w="min(390px, calc(100vw - 24px))"
      mah="calc(100dvh - 24px)"
      style={{ overflow: "auto", overscrollBehavior: "contain" }}
      tabIndex={0}
    >
      <Stack gap="sm">
        <Group align="flex-start" justify="space-between" wrap="nowrap" gap="xs">
          <Stack gap={4}>
            <Text size="xs" c="dimmed">{t("tutorials.progress", { current: index + 1, total: size })}</Text>
            <Title id={titleId} order={2} size="h4">{step.title}</Title>
          </Stack>
          <ActionIcon {...skipProps} variant="subtle" color="gray" size="md" aria-label={t("tutorials.close")}>
            <IconX size={18} aria-hidden="true" />
          </ActionIcon>
        </Group>
        <Text id={descriptionId} size="sm">{step.content}</Text>
        {illustration && <TutorialIllustration kind={illustration} />}
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Button
            size="xs"
            variant="subtle"
            color="gray"
            leftSection={<IconBooks size={15} aria-hidden="true" />}
            onClick={onLibrary}
          >
            {t("tutorials.library")}
          </Button>
          <Group gap="xs" ml="auto">
            {index > 0 && <Button {...backProps} size="xs" variant="default">{t("tutorials.back")}</Button>}
            <Button {...primaryProps} size="xs">{t(isLastStep ? "tutorials.done" : "tutorials.next")}</Button>
          </Group>
        </Group>
      </Stack>
    </Paper>
  );
}

export default function TutorialRunner({ definitions, pathname, onClose, onLibrary }: {
  definitions: readonly TutorialStep[];
  pathname: string;
  onClose: () => void;
  onLibrary: () => void;
}) {
  const { t } = useTranslation();
  const viewport = useViewportSize();
  const ready = useTourReady(definitions[0]?.target, pathname);
  useEffect(() => {
    if (!ready) return;
    // Joyride moves focus asynchronously between tooltips. Escape must work in that interval too.
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [onClose, ready]);
  const renderTooltip = useCallback(
    (props: TooltipRenderProps) => <TutorialTooltip {...props} onLibrary={onLibrary} />,
    [onLibrary],
  );
  const steps = useMemo<Step[]>(() => {
    if (!ready) return [];
    return definitions.map(({ target, title, body, illustration }) => {
      const anchor = visibleAnchor(target, pathname, viewport);
      return {
        target: anchor ?? "body",
        placement: anchor ? "auto" : "center",
        title: t(title),
        content: t(body),
        data: illustration,
      };
    });
  }, [definitions, pathname, ready, t, viewport]);

  if (!ready) {
    return (
      <Modal
        opened
        onClose={onClose}
        title={t("tutorials.label")}
        centered
        returnFocus={false}
        closeButtonProps={{ "aria-label": t("tutorials.close") }}
      >
        <Stack align="center" gap="md" py="md">
          <Loader size="sm" aria-hidden="true" />
          <Text size="sm">{t("common.loading")}</Text>
          <Button data-autofocus variant="default" size="xs" onClick={onClose}>
            {t("tutorials.close")}
          </Button>
        </Stack>
      </Modal>
    );
  }
  return (
    <Joyride
      steps={steps}
      run
      continuous
      tooltipComponent={renderTooltip}
      floatingOptions={{ hideArrow: true, shiftOptions: { crossAxis: true } }}
      options={{
        zIndex: 10000,
        skipBeacon: true,
        skipScroll: true,
        blockTargetInteraction: true,
        overlayClickAction: false,
        dismissKeyAction: false,
      }}
      locale={{ back: t("tutorials.back"), next: t("tutorials.next"), last: t("tutorials.done"), skip: t("tutorials.close") }}
      onEvent={(_, controls) => {
        const { status } = controls.info();
        if (status === STATUS.FINISHED || status === STATUS.SKIPPED) onClose();
      }}
    />
  );
}
