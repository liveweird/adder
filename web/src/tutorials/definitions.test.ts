import { describe, expect, test } from "vitest";
import i18n from "../i18n";
import { visibleSections } from "../utils/navigation";
import { guides, tutorialAtPath, tutorialSections } from "./definitions";

describe("tutorial coverage", () => {
  test.each([false, true])("every sidebar destination, footer link, and the organizer has a guide (admin=%s)", (admin) => {
    const sections = tutorialSections(visibleSections(admin));
    const items = sections.flatMap((section) => section.items);
    expect(items.some((leaf) => leaf.to === "/rooms/organize")).toBe(true);
    expect(items.some((leaf) => leaf.to === "/changelog")).toBe(true);
    const topics = items.map(({ to }) => {
      const guide = tutorialAtPath(to, sections);
      expect(guide, to).toBeDefined();
      return guide;
    });
    expect(new Set(topics).size).toBe(items.length);
  });

  test.each([
    ["/rooms/17", "room"],
    ["/rooms/17/threads/new", "room"],
    ["/rooms/17/threads/2", "room"],
    ["/rooms/17/search", "roomSearch"],
    ["/rooms/17/members", "roomMembers"],
    ["/rooms/17/workflow", "roomWorkflow"],
    ["/rooms/17/settings", "roomSettings"],
    ["/rooms/new", undefined],
    ["/rooms/organize/", "organizeRooms"],
    ["/teams/7", undefined],
    ["/changelog", "changelog"],
    ["/users/2/edit", undefined],
  ])("resolves %s to %s for a member", (path, guide) => {
    expect(tutorialAtPath(path, tutorialSections(visibleSections(false)))).toBe(guide);
  });

  test.each(["/users/new", "/users/2/edit", "/workflow-templates/4/edit"])("offers the library on the form route %s", (path) => {
    expect(tutorialAtPath(path, tutorialSections(visibleSections(true)))).toBeUndefined();
  });

  test("every step has nonempty content in both languages", () => {
    for (const steps of Object.values(guides)) {
      expect(steps.length).toBeGreaterThan(1);
      for (const { title, body } of steps) {
        for (const lng of ["en", "pl"]) {
          expect(i18n.getResource(lng, "translation", title)).toBeTruthy();
          expect(i18n.getResource(lng, "translation", body)).toBeTruthy();
        }
      }
    }
  });
});
