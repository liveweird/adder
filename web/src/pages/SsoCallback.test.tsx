import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Route, Routes, useLocation } from "react-router-dom";
import { clearSession } from "../api/session";
import { jsonResponse } from "../test/http";
import { renderWithProviders, screen, waitFor } from "../test/render";
import SsoCallback from "./SsoCallback";
import SessionBoundary from "../components/SessionBoundary";

const SESSION = {
  token: "access-sso",
  expiresAt: 1,
  refreshToken: "refresh-sso",
  refreshExpiresAt: 2,
  userId: 9,
  roles: [],
  disabledFeatures: [],
  language: "en",
};

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search + location.hash}</output>;
}

function renderCallback(hash = "#code=hand-off-1", withSessionBoundary = false) {
  const routes = (
    <Routes>
      <Route path="/login/sso" element={<><SsoCallback /><LocationProbe /></>} />
      <Route path="*" element={<LocationProbe />} />
    </Routes>
  );
  return renderWithProviders(
    <StrictMode>
      {withSessionBoundary ? <SessionBoundary>{routes}</SessionBoundary> : routes}
    </StrictMode>,
    { route: `/login/sso${hash}` },
  );
}

describe("SsoCallback", () => {
  let replaceMock: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    replaceMock = vi.spyOn(window.location, "replace").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });
  const fetchMock = () => vi.mocked(globalThis.fetch);

  test("exchanges once in StrictMode, scrubs the fragment and restores the saved path", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, SESSION));
    sessionStorage.setItem("adder.sso.returnTo", "/rooms/7?sort=-updatedAt#thread");
    renderCallback();

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/rooms/7?sort=-updatedAt#thread"));
    expect(fetchMock()).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("adder.auth.token")).toBe("access-sso");
    expect(sessionStorage.getItem("adder.sso.returnTo")).toBeNull();
  });

  test("restores the deep link when publishing the session remounts the app boundary", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, SESSION));
    sessionStorage.setItem("adder.sso.returnTo", "/rooms?q=e2e-sso");
    renderCallback("#code=hand-off-1", true);

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/rooms?q=e2e-sso"));
    expect(fetchMock()).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("adder.auth.token")).toBe("access-sso");
  });

  test("strips the one-time code while the exchange is pending", async () => {
    fetchMock().mockReturnValue(new Promise(() => undefined));
    renderCallback();
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(/^\/login\/sso$/));
  });

  test("rejects an external saved destination", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, SESSION));
    sessionStorage.setItem("adder.sso.returnTo", "//evil.example/steal");
    renderCallback();
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/"));
  });

  test("does not replace a newer session boundary", async () => {
    let respond!: (response: Response) => void;
    fetchMock().mockReturnValue(new Promise<Response>((resolve) => { respond = resolve; }));
    renderCallback();
    await waitFor(() => expect(fetchMock()).toHaveBeenCalledTimes(1));
    clearSession();
    respond(jsonResponse(200, SESSION));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(/^\/login$/));
    expect(localStorage.getItem("adder.auth.token")).toBeNull();
  });

  test("ignores a successful exchange after the callback unmounts", async () => {
    let respond!: (response: Response) => void;
    fetchMock().mockReturnValue(new Promise<Response>((resolve) => { respond = resolve; }));
    const view = renderCallback();
    await waitFor(() => expect(fetchMock()).toHaveBeenCalledTimes(1));
    view.unmount();
    respond(jsonResponse(200, SESSION));
    await Promise.resolve();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(localStorage.getItem("adder.auth.token")).toBeNull();
  });

  test("does not exchange a callback over an already active session", async () => {
    localStorage.setItem("adder.auth.token", "current-session");
    sessionStorage.setItem("adder.sso.returnTo", "/rooms/7");
    renderCallback();
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(/^\/$/));
    expect(fetchMock()).not.toHaveBeenCalled();
    expect(localStorage.getItem("adder.auth.token")).toBe("current-session");
    expect(sessionStorage.getItem("adder.sso.returnTo")).toBeNull();
  });

  test("reports an invalid handoff and offers the sign-in page", async () => {
    fetchMock().mockResolvedValue(jsonResponse(401, { title: "Unauthorized", status: 401 }));
    renderCallback();
    expect(await screen.findByText(/sign-in link is no longer valid/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to sign in" })).toHaveAttribute("href", "/login");
  });

  test("reports a throttled exchange", async () => {
    fetchMock().mockResolvedValue(jsonResponse(429, { title: "Too Many Requests", status: 429 }));
    renderCallback();
    expect(await screen.findByText("Too many attempts. Try again in a minute.")).toBeInTheDocument();
  });

  test("reports an exchange network failure", async () => {
    fetchMock().mockRejectedValue(new Error("offline"));
    renderCallback();
    expect(await screen.findByText(/sign-in could not be completed/i)).toBeInTheDocument();
  });

  test.each(["", "#code=", "#other=1"])("a missing code (%s) does not call the exchange", async (hash) => {
    renderCallback(hash);
    expect(await screen.findByText(/sign-in link is no longer valid/i)).toBeInTheDocument();
    expect(fetchMock()).not.toHaveBeenCalled();
  });
});
