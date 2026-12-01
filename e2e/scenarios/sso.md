# Optional enterprise sign-in

- **Spec** [tests/sso.spec.ts](../tests/sso.spec.ts)
- **Actors** A throwaway administrator, an existing local member, and a disposable OIDC test provider
- **Owns** One throwaway administrator and one uniquely named member

## Scenario: an assigned provider identity signs in to the existing account until removed

1. The administrator opens the member's edit page and assigns the provider subject.
   - *Expected* The assigned subject is shown.
2. The member follows a rooms deep link and completes sign-in with the test provider.
   - *Expected* Adder opens the requested rooms view.
3. The administrator removes the assignment. The member retries provider sign-in and then signs in with their existing password.
   - *Expected* Adder refuses provider sign-in and accepts the password.

## Scenario: cancelling provider sign-in returns to the password form

1. The visitor starts provider sign-in and cancels in the provider form.
   - *Expected* Adder shows the cancellation on the clean sign-in URL and offers password sign-in.
