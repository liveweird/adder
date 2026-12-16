import userEvent from "@testing-library/user-event";
import { useLocation, useNavigate } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { renderWithProviders, screen, within } from "../test/render";
import { visibleSections } from "../utils/navigation";
import { tutorialSections } from "./definitions";
import TutorialButton from "./TutorialButton";
import TutorialOverlay from "./TutorialOverlay";
import { useTutorials } from "./useTutorials";
import type { TutorialStep } from "./definitions";

vi.mock("./TutorialRunner", () => ({
  default: ({ definitions, pathname, onClose, onLibrary }: {
    definitions: readonly TutorialStep[];
    pathname: string;
    onClose: () => void;
    onLibrary: () => void;
  }) => (
    <div role="dialog" aria-label="Active tutorial">
      <p>{definitions[0].title}</p>
      <p>{pathname}</p>
      <button onClick={onClose}>Done</button>
      <button onClick={onLibrary}>Back to library</button>
    </div>
  ),
}));

function Shell({ admin = false }: { admin?: boolean }) {
  const sections = tutorialSections(visibleSections(admin));
  const tutorial = useTutorials(sections);
  const navigate = useNavigate();
  const { search } = useLocation();
  return (
    <>
      <div inert={tutorial.open}>
        <TutorialButton current={tutorial.current} onOpen={tutorial.openCurrent} />
        <button onClick={(event) => tutorial.openLibrary(event.currentTarget)}>Open library</button>
      </div>
      <button onClick={() => void navigate(-1)}>Browser Back</button>
      <output data-testid="location-query">{search}</output>
      <TutorialOverlay sections={sections} tutorial={tutorial} />
    </>
  );
}

test("the contextual button starts the current guide in place and gets focus back when the guide closes", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Shell />, { route: "/rooms/17/members?search=ann" });
  const launcher = screen.getByRole("button", { name: "How this page works" });
  await user.click(launcher);
  const guide = await screen.findByRole("dialog", { name: "Active tutorial" });
  expect(within(guide).getByText("tutorials.guides.roomMembers.overview.title")).toBeInTheDocument();
  expect(within(guide).getByText("/rooms/17/members")).toBeInTheDocument();
  expect(launcher.closest("[inert]")).toBeInTheDocument();
  await user.click(within(guide).getByRole("button", { name: "Done" }));
  expect(guide).not.toBeInTheDocument();
  expect(launcher).toHaveFocus();
});

test("the account library shows role-appropriate guides, navigates once, and closes on browser Back", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Shell />);
  const launcher = screen.getByRole("button", { name: "Open library" });
  await user.click(launcher);
  const library = within(screen.getByRole("dialog", { name: "Tutorials" }));
  expect(library.queryByRole("button", { name: "Users" })).not.toBeInTheDocument();
  expect(library.getByRole("button", { name: "Changelog" })).toBeVisible();
  expect(library.getByRole("button", { name: "Teams" })).toBeVisible();
  await user.click(library.getByRole("button", { name: "Search" }));
  const guide = await screen.findByRole("dialog", { name: "Active tutorial" });
  expect(within(guide).getByText("/search")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Browser Back" }));
  expect(guide).not.toBeInTheDocument();
  expect(launcher).toHaveFocus();
});

test("the quick tour stays on the current page and the library can be reopened from it", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Shell admin />, { route: "/notification-preferences" });
  const launcher = screen.getByRole("button", { name: "Tutorials" });
  await user.click(launcher);
  const library = within(screen.getByRole("dialog", { name: "Tutorials" }));
  expect(library.getByRole("button", { name: "Users" })).toBeVisible();
  await user.click(library.getByRole("button", { name: "Quick app tour" }));
  const guide = await screen.findByRole("dialog", { name: "Active tutorial" });
  expect(within(guide).getByText("/notification-preferences")).toBeInTheDocument();
  await user.click(within(guide).getByRole("button", { name: "Back to library" }));
  expect(guide).not.toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "Tutorials" })).toBeVisible();
});

test("an administration guide closes if the session loses permission to see it", async () => {
  const user = userEvent.setup();
  const { rerender } = renderWithProviders(<Shell admin />, { route: "/users" });
  const launcher = screen.getByRole("button", { name: "How this page works" });
  await user.click(launcher);
  await screen.findByRole("dialog", { name: "Active tutorial" });
  rerender(<Shell />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Tutorials" })).toHaveFocus();
});

test("choosing the page already open from the library preserves its search query", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Shell />, { route: "/search?q=incident" });
  const launcher = screen.getByRole("button", { name: "Open library" });
  await user.click(launcher);
  const library = within(screen.getByRole("dialog", { name: "Tutorials" }));
  await user.click(library.getByRole("button", { name: "Search" }));
  const guide = await screen.findByRole("dialog", { name: "Active tutorial" });
  expect(within(guide).getByText("/search")).toBeInTheDocument();
  expect(screen.getByTestId("location-query")).toHaveTextContent("?q=incident");
  await user.click(within(guide).getByRole("button", { name: "Done" }));
  expect(launcher).toHaveFocus();
});
