import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { act, renderWithProviders, screen, waitFor } from "../test/render";
import { jsonResponse } from "../test/http";
import { Route, Routes, useLocation } from "react-router-dom";
import { consumeSignedOut, flagSignedOut } from "../auth";
import Login from "./Login";

function DestinationProbe() {
  const location = useLocation();
  return <div>{`${location.pathname}${location.search}${location.hash}`}</div>;
}

const SESSION = {
  token: "access-1",
  expiresAt: 1,
  refreshToken: "refresh-1",
  refreshExpiresAt: 2,
  userId: 7,
  roles: [],
};

describe("Login", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    // Provider-start tests must not redirect a later password-login test to their saved path.
    sessionStorage.removeItem("adder.sso.returnTo");
    vi.unstubAllGlobals();
    // The signed-out banner flag is module-level state: a test that flags it without rendering the login page must not leak it.
    consumeSignedOut();
  });

  const fetchMock = () => fetch as unknown as ReturnType<typeof vi.fn>;

  function mockAuthFlow(responses: Record<string, Array<Response | Error>>, sso: { label: string } | null = null) {
    fetchMock().mockImplementation((url: string) => {
      if (url === "/api/v1/login/options") return Promise.resolve(jsonResponse(200, { sso }));
      const response = responses[url]?.shift();
      if (response instanceof Error) return Promise.reject(response);
      return Promise.resolve(response ?? jsonResponse(404, {}));
    });
  }

  async function submit(email = "user@test.example", password = "correct-horse") {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Email"), email);
    await user.type(screen.getByLabelText("Password"), password);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
  }

  test("client-side validation blocks an empty submit without a request", async () => {
    renderWithProviders(<Login />, { route: "/login" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Enter a valid email")).toBeInTheDocument();
    expect(screen.getByText("Password is required")).toBeInTheDocument();
    expect(fetchMock().mock.calls.some(([url]) => url === "/api/v1/login")).toBe(false);
  });

  test("offers the configured provider alongside password sign-in", async () => {
    mockAuthFlow({}, { label: "Okta" });
    renderWithProviders(<Login />, { route: "/login" });
    expect(await screen.findByRole("button", { name: "Sign in with Okta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByText("or")).toBeInTheDocument();
  });

  test("starts provider sign-in with the validated deep link", async () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
    mockAuthFlow({}, { label: "Okta" });
    renderWithProviders(<Login />, {
      route: "/login",
      state: { from: { pathname: "/rooms", search: "?q=mine" } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sign in with Okta" }));
    expect(assign).toHaveBeenCalledWith("/api/v1/login/sso/start");
    expect(sessionStorage.getItem("adder.sso.returnTo")).toBe("/rooms?q=mine");
    assign.mockRestore();
  });

  test("shows a provider cancellation without hiding password sign-in and clears the fragment", async () => {
    mockAuthFlow({}, { label: "Okta" });
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<><Login /><DestinationProbe /></>} />
      </Routes>,
      { route: "/login#sso_error=cancelled" },
    );
    expect(await screen.findByText("Sign-in was cancelled. Try again, or use your password.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("/login")).toBeInTheDocument());
  });

  test("keeps password sign-in available when provider discovery fails", async () => {
    fetchMock().mockResolvedValue(jsonResponse(503, { title: "Unavailable", status: 503 }));
    renderWithProviders(<Login />, { route: "/login" });
    expect(await screen.findByText(/single sign-on options could not be loaded/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry single sign-on" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  test("retries provider discovery without disturbing the password form", async () => {
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(503, { title: "Unavailable", status: 503 }))
      .mockResolvedValueOnce(jsonResponse(200, { sso: { label: "Okta" } }));
    renderWithProviders(<Login />, { route: "/login" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Retry single sign-on" }));
    expect(await screen.findByRole("button", { name: "Sign in with Okta" })).toBeInTheDocument();
  });

  test("maps an unknown provider error to the generic safe message", async () => {
    mockAuthFlow({});
    renderWithProviders(<Login />, { route: "/login#sso_error=unexpected" });
    expect(await screen.findByText(/single sign-on failed/i)).toBeInTheDocument();
  });

  test("a successful login persists the session", async () => {
    mockAuthFlow({ "/api/v1/login": [jsonResponse(200, SESSION)] });
    renderWithProviders(<Login />, { route: "/login" });
    await submit();
    await waitFor(() => expect(localStorage.getItem("adder.auth.token")).toBe("access-1"));
  });

  test("the password-changed notice replaces the generic signed-out one", () => {
    flagSignedOut("passwordChanged");
    renderWithProviders(<Login />, { route: "/login" });
    expect(screen.getByText("Your password was changed. Sign in with your new password.")).toBeInTheDocument();
    expect(screen.queryByText("You've been signed out.")).not.toBeInTheDocument();
  });

  test("a speculative login render cannot consume the signed-out notice before commit", async () => {
    let release!: () => void;
    let ready = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    function SuspendUntilReady() {
      if (!ready) throw gate;
      return null;
    }

    flagSignedOut();
    const login = renderWithProviders(
      <Suspense fallback={<p>loading login</p>}>
        <Login />
        <SuspendUntilReady />
      </Suspense>,
      { route: "/login" },
    );
    expect(screen.getByText("loading login")).toBeInTheDocument();

    await act(async () => {
      ready = true;
      release();
      await gate;
    });

    expect(screen.getByText("You've been signed out.")).toBeInTheDocument();

    login.unmount();
    renderWithProviders(<Login />, { route: "/login" });
    expect(screen.queryByText("You've been signed out.")).not.toBeInTheDocument();
  });

  test("a successful login restores the deep link's query string and hash", async () => {
    mockAuthFlow({ "/api/v1/login": [jsonResponse(200, SESSION)] });
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/contracts" element={<DestinationProbe />} />
      </Routes>,
      { route: "/login", state: { from: { pathname: "/contracts", search: "?type=OPENAPI", hash: "#quality-probe" } } },
    );
    await submit();
    expect(await screen.findByText("/contracts?type=OPENAPI#quality-probe")).toBeInTheDocument();
  });

  test("a saved path without query or hash is restored as the bare path", async () => {
    mockAuthFlow({ "/api/v1/login": [jsonResponse(200, SESSION)] });
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/teams" element={<DestinationProbe />} />
      </Routes>,
      { route: "/login", state: { from: { pathname: "/teams" } } },
    );
    await submit();
    expect(await screen.findByText("/teams")).toBeInTheDocument();
  });

  test("401 shows the invalid-credentials message", async () => {
    mockAuthFlow({ "/api/v1/login": [jsonResponse(401, { title: "Unauthorized", status: 401 })] });
    renderWithProviders(<Login />, { route: "/login" });
    await submit();
    expect(await screen.findByText("Invalid email or password")).toBeInTheDocument();
  });

  test("429 shows a neutral temporary sign-in limit", async () => {
    mockAuthFlow({ "/api/v1/login": [jsonResponse(429, { title: "Too Many Requests", status: 429 })] });
    renderWithProviders(<Login />, { route: "/login" });
    await submit();
    expect(await screen.findByText(/Sign-in is temporarily limited/)).toBeInTheDocument();
  });

  test("an unexpected status shows the generic status message", async () => {
    mockAuthFlow({ "/api/v1/login": [jsonResponse(500, { title: "Internal Server Error", status: 500 })] });
    renderWithProviders(<Login />, { route: "/login" });
    await submit();
    expect(await screen.findByText("Login failed (500)")).toBeInTheDocument();
  });

  test("a network failure shows the generic connectivity message", async () => {
    mockAuthFlow({ "/api/v1/login": [new Error("offline")] });
    renderWithProviders(<Login />, { route: "/login" });
    await submit();
    expect(
      await screen.findByText("Login failed. Check your connection and try again."),
    ).toBeInTheDocument();
  });

  test("an MFA challenge switches to the code step; the verified code signs in", async () => {
    mockAuthFlow({
      "/api/v1/login": [jsonResponse(200, { mfaRequired: true, challengeId: "ch-9", expiresAt: 99 })],
      "/api/v1/login/mfa": [jsonResponse(200, {
          token: "t", expiresAt: 1, refreshToken: "r", refreshExpiresAt: 2, userId: 7,
          roles: [], disabledFeatures: [], language: "en",
        })],
    });
    const user = userEvent.setup();
    renderWithProviders(<Login />, { route: "/login" });
    await submit();

    // The card switched to the PIN step — no session yet.
    expect(await screen.findByText("Enter your sign-in code")).toBeInTheDocument();
    expect(localStorage.getItem("adder.auth.token")).toBeNull();

    const pin = screen.getAllByRole("textbox");
    for (let i = 0; i < 6; i += 1) await user.type(pin[i], String(i + 1));
    await user.click(screen.getByRole("button", { name: "Verify code" }));

    await waitFor(() => expect(localStorage.getItem("adder.auth.token")).toBe("t"));
    const [url, init] = fetchMock().mock.calls.at(-1)!;
    expect(url).toBe("/api/v1/login/mfa");
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      challengeId: "ch-9",
      code: "123456",
    });
  });

  test("a wrong code shows the invalid-code message and stays on the PIN step", async () => {
    mockAuthFlow({
      "/api/v1/login": [jsonResponse(200, { mfaRequired: true, challengeId: "ch-9", expiresAt: 99 })],
      "/api/v1/login/mfa": [jsonResponse(401, { title: "Unauthorized", status: 401 })],
    });
    const user = userEvent.setup();
    renderWithProviders(<Login />, { route: "/login" });
    await submit();
    await screen.findByText("Enter your sign-in code");

    const pin = screen.getAllByRole("textbox");
    for (let i = 0; i < 6; i += 1) await user.type(pin[i], "0");
    await user.click(screen.getByRole("button", { name: "Verify code" }));

    expect(
      await screen.findByText("That code is invalid or has expired. Sign in again to get a new one."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Verify code" })).toBeInTheDocument();
  });

  test("Back to sign in leaves the code step and returns to the credentials form", async () => {
    mockAuthFlow({
      "/api/v1/login": [jsonResponse(200, { mfaRequired: true, challengeId: "ch-9", expiresAt: 99 })],
    });
    const user = userEvent.setup();
    renderWithProviders(<Login />, { route: "/login" });
    await submit();
    await screen.findByText("Enter your sign-in code");
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("Enter your sign-in code")).not.toBeInTheDocument();
  });

  test("links to the self-service password reset", () => {
    renderWithProviders(<Login />, { route: "/login" });
    expect(screen.getByRole("link", { name: /forgot password/i })).toHaveAttribute(
      "href",
      "/reset-password",
    );
  });
});
