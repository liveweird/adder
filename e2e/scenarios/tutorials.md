# Guided tutorials

- **Spec**: [tests/tutorials.spec.ts](../tests/tutorials.spec.ts)
- **Actors**: the seed administrator (`admin@adder.local`)
- **Owns** (exclusive server-side state): nothing — this journey is read-only

## Scenario: tutorials cover the shell and visible navigation without changing workspace data

1. The admin opens the tutorial library from the account menu on a phone-sized viewport.
   - *Expected*: the tutorial button sits beside Search, and the library is an accessible dialog
     containing the quick app tour and all available sidebar guides, including admin pages.
2. They start the quick app tour, move forward and back, then press Escape.
   - *Expected*: the four-step guide exposes progress and explicit controls, and Escape closes it.
3. They choose the Search guide from the library.
   - *Expected*: the app navigates to `/search`, waits for the Search heading, and opens the guide.
4. They complete the guide, reopen it from the header, then press Escape.
   - *Expected*: the guide shows an example structured query, restarts at step one, closes
     cleanly, restores focus to the launcher, and does not change workspace data.

## Scenario: the walkthrough and library keep keyboard focus and are accessible in dark mode

1. The admin opens the Home guide with Enter, then tabs through its controls.
   - *Expected*: Help, Search, Notifications, and the account menu appear in that order on the
     right. Focus starts inside the guide and cycles through its controls.
2. They open the tutorial library, then dismiss it with Escape.
   - *Expected*: the library replaces the guide and Escape returns focus to the header button.
     Both overlays pass a dark-mode WCAG A/AA scan.
3. They open the changelog from the sidebar version link and open the tutorial from the header.
   - *Expected*: the changelog has its own contextual guide.
