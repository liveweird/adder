# user management

- **Spec**: [tests/users.spec.ts](../tests/users.spec.ts)
- **Actors**: the seed administrator (`admin@adder.local`); one throwaway user created through
  the UI (email carries the `e2e` marker)
- **Owns** (exclusive server-side state): its throwaway user, deleted at the end; the seed
  admin is never mutated — its row is only read (the own-row assertions)

## Scenario: user operations stay visible on a narrow phone

1. The admin opens Users at 320px wide and opens their row menu.
   - *Expected*: the operations button and Edit action are reachable without scrolling the table horizontally.

## Scenario: admin creates a user who signs in, changes their password, and is finally deleted

1. The admin signs in, opens `/users` and filters the Users list to their own row.
   - *Expected*: the row carries the **You** badge and offers **Edit** but neither **Delete**
     nor **Reset password** (self-reset needs the current password; self-delete is blocked
     server-side too).
2. The admin creates a throwaway user — no password field anywhere; on create, the one-time
   reveal modal shows the generated 16-character password (masked until **Show password**),
   which the journey captures before deliberately closing the modal.
3. The new user signs in with the revealed password.
   - *Expected*: no **Users** item in the nav, and `/users` bounces to the Home page — the management
     surface is ADMIN-only.
4. They change their own password on the **Change password** page (current + new + confirm).
   - *Expected*: the app signs this device out by itself: the sign-in page opens with "Your password was
     changed. Sign in with your new password." (the change ended every token of the account).
5. Back as the admin: the throwaway user is promoted to **Administrator** via the edit form
   (the name-filtered list then shows the Admin badge), and afterwards deleted via the row's
   confirm modal.
6. A fresh, filtered load of the list shows no such user, and signing in with the deleted
   account's (changed) password is rejected.

## Scenario: an admin's demotion and deletion reach a signed-in user on their next request

- **Actors**: the seed administrator in one browser context; one throwaway user (promoted to Administrator first) in a
  second context. Both are cleaned up: the user is deleted in the scenario itself.
- Live updates are paused in the throwaway user's browser using the socket-cap response. Each account change
  reaches that browser through the HTTP requests from its next navigation.

1. The admin creates a throwaway user and promotes it to **Administrator**; the user signs in in the second context and
   sees the **Users** nav item.
2. The admin removes the Administrator role.
   - *Expected*: on the user's next navigation the old token is refused, the silent refresh brings the regular-user
     roles, the **Users** item disappears, `/users` bounces home, and the user is still signed in.
3. The admin deletes the user.
   - *Expected*: the user's next navigation cannot refresh either: it lands on the sign-in page with "You've been
     signed out."

## Not covered here (and why)

- **The last-administrator 409s and the self-delete 403** — pinned exhaustively by the server
  suite (`UserRoutesTest`, with `TestUsers.withSoloAdmins`) and the page unit tests; e2e keeps
  to the happy lifecycle.
- **The admin Reset-password reveal** — unit-tested (`Users.test.tsx`); the create-flow reveal
  covered here exercises the same component.
