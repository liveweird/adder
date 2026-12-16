import { expect, test } from "vitest";
import { renderWithProviders, screen, within } from "../test/render";
import TutorialIllustration from "./TutorialIllustration";

test("access rules are presented as readable policy rows", () => {
  renderWithProviders(<TutorialIllustration kind="access" />);
  const rows = within(screen.getByRole("list")).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows[1]).toHaveTextContent("Restricted, visible");
  expect(rows[1]).toHaveTextContent("Owners approve requests to join.");
});

test("workflow illustrates a sequence, while query examples include their effect in words", () => {
  const { rerender } = renderWithProviders(<TutorialIllustration kind="workflow" />);
  const flow = screen.getByRole("list");
  expect(flow.tagName).toBe("OL");
  expect(within(flow).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Initial status", "Change status", "Close thread",
  ]);
  rerender(<TutorialIllustration kind="search" />);
  const rows = within(screen.getByRole("list")).getAllByRole("listitem");
  expect(rows[1]).toHaveTextContent("hashtag:incident");
  expect(rows[1]).toHaveTextContent("Threads containing a hashtag");
});
