import { lazy, Suspense } from "react";
import { Button, Modal, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { IconArrowUpRight, IconPlayerPlay } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import ErrorBoundary from "../components/ErrorBoundary";
import LoadingBlock from "../components/LoadingBlock";
import type { NavSection } from "../utils/navigation";
import type { useTutorials } from "./useTutorials";
import classes from "./TutorialOverlay.module.css";

const TutorialRunner = lazy(() => import("./TutorialRunner"));

export default function TutorialOverlay({ sections, tutorial }: { sections: readonly NavSection[]; tutorial: ReturnType<typeof useTutorials> }) {
  const { t } = useTranslation();
  if (!tutorial.open) return null;

  const overlay = {
    opened: true,
    onClose: tutorial.close,
    closeButtonProps: { "aria-label": t("common.action.close") },
    returnFocus: false,
    centered: true,
  } as const;
  const loading = (
    <Modal {...overlay} title={t("tutorials.label")}>
      <LoadingBlock />
    </Modal>
  );

  if (tutorial.libraryOpen) {
    return (
      <Modal {...overlay} size="lg" title={t("tutorials.label")}>
        <Stack gap="lg">
          <div className={classes.intro}>
            <Text size="sm" c="dimmed">{t("tutorials.intro")}</Text>
            <Button data-autofocus leftSection={<IconPlayerPlay size={16} aria-hidden="true" />} onClick={tutorial.startApp}>
              {t("tutorials.quickTour")}
            </Button>
          </div>
          <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="lg">
            {sections.map(({ label, items }) => (
              <Stack key={label} gap={4}>
                <Title order={3} size="sm" mb={4}>{t(label)}</Title>
                {items.map(({ to, label: title, icon: Icon }) => (
                  <Button
                    key={to}
                    className={classes.guide}
                    leftSection={<Icon size={17} stroke={1.6} aria-hidden="true" />}
                    rightSection={<IconArrowUpRight size={14} aria-hidden="true" />}
                    justify="space-between"
                    variant="default"
                    onClick={() => tutorial.startAt(to)}
                  >
                    {t(title)}
                  </Button>
                ))}
              </Stack>
            ))}
          </SimpleGrid>
        </Stack>
      </Modal>
    );
  }

  if (!tutorial.steps) return loading;
  return (
    <ErrorBoundary fallback={(
      <Modal {...overlay} title={t("common.errorBoundary.title")}>
        <Text size="sm">{t("common.errorBoundary.message")}</Text>
      </Modal>
    )}>
      <Suspense fallback={loading}>
        <TutorialRunner
          definitions={tutorial.steps}
          pathname={tutorial.pathname}
          onClose={tutorial.close}
          onLibrary={tutorial.browse}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
