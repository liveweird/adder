import { useState, type ComponentType } from "react";
import userEvent from "@testing-library/user-event";
import type { Controls, EventData, Props, Step, TooltipRenderProps } from "react-joyride";
import { expect, test, vi } from "vitest";
import { act, renderWithProviders, screen, waitFor } from "../test/render";
import type { TutorialStep } from "./definitions";
import TutorialRunner from "./TutorialRunner";

vi.mock("react-joyride", async () => {
  const React = await import("react");
  const status = { FINISHED: "finished", SKIPPED: "skipped" } as const;

  function MockJoyride(props: Props) {
    const [index, setIndex] = React.useState(0);
    const step = props.steps[index] as Step | undefined;
    const Tooltip = props.tooltipComponent as ComponentType<TooltipRenderProps> | undefined;
    if (!step || !Tooltip) return null;

    const end = (nextStatus: typeof status.FINISHED | typeof status.SKIPPED) => {
      const controls = { info: () => ({ status: nextStatus }) } as unknown as Controls;
      props.onEvent?.({} as EventData, controls);
    };
    const controls = { skip: () => end(status.SKIPPED) } as unknown as Controls;
    const buttonProps = (label: string, onClick: () => void) => ({
      "aria-label": label,
      "data-action": "action",
      onClick,
      role: "button",
      title: label,
    });
    const target = step.target instanceof HTMLElement ? step.target.tagName : String(step.target);

    return (
      <>
        <output data-testid="tour-target">{target}</output>
        <Tooltip
          {...({
            backProps: buttonProps("Back", () => setIndex((current) => current - 1)),
            primaryProps: buttonProps(index + 1 === props.steps.length ? "Done" : "Next", () => index + 1 === props.steps.length
              ? end(status.FINISHED)
              : setIndex((current) => current + 1)),
            skipProps: buttonProps("Close tutorial", () => end(status.SKIPPED)),
            controls,
            index,
            isLastStep: index + 1 === props.steps.length,
            size: props.steps.length,
            step,
            tooltipProps: { "aria-modal": true, role: "alertdialog" },
          } as unknown as TooltipRenderProps)}
        />
      </>
    );
  }

  return { Joyride: MockJoyride, STATUS: status };
});

const steps: readonly TutorialStep[] = [
  {
    title: "tutorials.guides.home.overview.title",
    body: "tutorials.guides.home.overview.body",
  },
  {
    title: "tutorials.guides.home.actions.title",
    body: "tutorials.guides.home.actions.body",
    illustration: "home",
  },
];

test("moves through a guide, goes back, and finishes it", async () => {
  const onClose = vi.fn();
  const user = userEvent.setup();
  renderWithProviders(<TutorialRunner definitions={steps} pathname="/" onClose={onClose} onLibrary={vi.fn()} />);

  expect(screen.getByRole("dialog", { name: "Your work at a glance" })).toHaveAccessibleDescription(
    /Home brings together/,
  );
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByRole("dialog", { name: "Continue where attention is needed" })).toBeVisible();
  expect(screen.getByText("Replies quoting you")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("dialog", { name: "Your work at a glance" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(onClose).toHaveBeenCalledOnce();
});

test("can leave a guide for the library and can close it with Escape", async () => {
  const onClose = vi.fn();
  const onLibrary = vi.fn();
  const user = userEvent.setup();
  const { rerender } = renderWithProviders(
    <TutorialRunner definitions={steps} pathname="/" onClose={onClose} onLibrary={onLibrary} />,
  );

  await user.click(screen.getByRole("button", { name: "Tutorial library" }));
  expect(onLibrary).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();

  rerender(<TutorialRunner definitions={steps} pathname="/" onClose={onClose} onLibrary={onLibrary} />);
  await user.keyboard("{Tab}");
  expect(onClose).not.toHaveBeenCalled();
  // Focus can briefly leave the tooltip while Joyride switches steps.
  (document.activeElement as HTMLElement).blur();
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledOnce();
});

test("waits for the destination heading, then falls back to a centered step when it is offscreen", async () => {
  function LazyPage() {
    const [loaded, setLoaded] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setLoaded(true)}>Load page</button>
        {loaded && <h2 data-tour="page-heading" data-tour-path="/rooms">Rooms</h2>}
        <TutorialRunner
          definitions={[{ ...steps[0], target: "page-heading" }]}
          pathname="/rooms"
          onClose={vi.fn()}
          onLibrary={vi.fn()}
        />
      </>
    );
  }

  const user = userEvent.setup();
  renderWithProviders(<LazyPage />);
  expect(screen.getByRole("dialog", { name: "Tutorials" })).toBeVisible();
  await waitFor(() => expect(
    screen.getAllByRole("button", { name: "Close tutorial" }).some((button) => button === document.activeElement),
  ).toBe(true));
  await user.click(screen.getByRole("button", { name: "Load page" }));
  expect(await screen.findByRole("dialog", { name: "Your work at a glance" })).toBeVisible();
  expect(screen.getByTestId("tour-target")).toHaveTextContent("body");
});

test("anchors a step to a visible heading for the current route", async () => {
  renderWithProviders(
    <>
      <h2 data-tour="page-heading" data-tour-path="/old">Old page</h2>
      <h2
        data-tour="page-heading"
        data-tour-path="/rooms"
        ref={(element) => {
          if (element) {
            element.getBoundingClientRect = () => ({
              bottom: 80, height: 40, left: 20, right: 180, top: 40, width: 160, x: 20, y: 40, toJSON: () => undefined,
            });
          }
        }}
      >
        Rooms
      </h2>
      <TutorialRunner
        definitions={[{ ...steps[0], target: "page-heading" }]}
        pathname="/rooms"
        onClose={vi.fn()}
        onLibrary={vi.fn()}
      />
    </>,
  );

  await waitFor(() => expect(screen.getByTestId("tour-target")).toHaveTextContent("H2"));
});

test("anchors a shell step to the visible navigation control when the desktop element is hidden", () => {
  renderWithProviders(
    <>
      <nav data-tour="navigation" hidden />
      <button
        data-tour="navigation"
        ref={(element) => {
          if (element) {
            element.getBoundingClientRect = () => ({
              bottom: 40, height: 32, left: 8, right: 40, top: 8, width: 32, x: 8, y: 8, toJSON: () => undefined,
            });
          }
        }}
      >
        Navigation
      </button>
      <TutorialRunner
        definitions={[{ ...steps[0], target: "navigation" }]}
        pathname="/"
        onClose={vi.fn()}
        onLibrary={vi.fn()}
      />
    </>,
  );
  expect(screen.getByTestId("tour-target")).toHaveTextContent("BUTTON");
});

test("starts with a centered fallback if destination chrome does not load in time", async () => {
  vi.useFakeTimers();
  try {
    renderWithProviders(
      <TutorialRunner
        definitions={[{ ...steps[0], target: "page-heading" }]}
        pathname="/rooms"
        onClose={vi.fn()}
        onLibrary={vi.fn()}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Tutorials" })).toBeVisible();
    await act(async () => vi.advanceTimersByTime(3_500));
    expect(screen.getByRole("dialog", { name: "Your work at a glance" })).toBeVisible();
    expect(screen.getByTestId("tour-target")).toHaveTextContent("body");
  } finally {
    vi.useRealTimers();
  }
});
