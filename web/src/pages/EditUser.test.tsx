import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { screen, waitFor, within } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router-dom";
import EditUser from "./EditUser";
import i18n from "../i18n";
import { jsonResponse } from "../test/http";
import { renderWithProviders } from "../test/render";

const TOKEN_KEY = "adder.auth.token";
const ROLES_KEY = "adder.auth.roles";

type FetchMock = ReturnType<typeof vi.fn>;

const STORED_USER = {
  id: 7,
  name: "Bob Basic",
  email: "bob@example.com",
  roles: [] as string[],
  disabledFeatures: ["MFA"],
};

function PathProbe() {
  const location = useLocation();
  return <div data-testid="probe">{location.pathname}</div>;
}

function renderEdit(route = "/users/7/edit") {
  return renderWithProviders(
    <Routes>
      <Route path="/users/:id/edit" element={<EditUser />} />
      <Route path="/users" element={<PathProbe />} />
      <Route path="/" element={<PathProbe />} />
    </Routes>,
    { route },
  );
}

function mockGetAndPut(
  mockFetch: FetchMock,
  putStatus = 204,
  putBody: unknown = null,
  initialIdentity: { issuer: string; subject: string } | null = null,
  provider: { label: string } | null = null,
  storedUser = STORED_USER,
) {
  let identity = initialIdentity;
  mockFetch.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "GET" && url === "/api/v1/users/7") {
      return Promise.resolve(jsonResponse(200, storedUser));
    }
    if (method === "PUT" && url === "/api/v1/users/7/language") {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (method === "PUT" && url === "/api/v1/users/7") {
      return Promise.resolve(
        putStatus === 204
          ? new Response(null, { status: 204 })
          : jsonResponse(putStatus, putBody ?? { title: "x", status: putStatus }),
      );
    }
    if (method === "GET" && url === "/api/v1/login/options") {
      return Promise.resolve(jsonResponse(200, { sso: provider }));
    }
    if (method === "GET" && url === "/api/v1/users/7/sso") {
      return Promise.resolve(jsonResponse(200, { identity }));
    }
    if (method === "PUT" && url === "/api/v1/users/7/sso") {
      const body = JSON.parse(init?.body as string) as { subject: string };
      identity = { issuer: "https://example.okta.com/oauth2/default", subject: body.subject };
      return Promise.resolve(jsonResponse(200, { identity }));
    }
    if (method === "DELETE" && url === "/api/v1/users/7/sso") {
      identity = null;
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(jsonResponse(404, {}));
  });
}

describe("EditUser page", () => {
  let mockFetch: FetchMock;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
    localStorage.setItem(TOKEN_KEY, "fake-token");
    localStorage.setItem(ROLES_KEY, JSON.stringify(["ADMIN"]));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  test("pre-fills the form, PUTs the edited user with roles, and navigates back", async () => {
    mockGetAndPut(mockFetch);
    const user = userEvent.setup();
    renderEdit();

    const nameInput = (await screen.findByLabelText(/^name( \*)?$/i)) as HTMLInputElement;
    await waitFor(() => expect(nameInput.value).toBe("Bob Basic"));

    await user.clear(nameInput);
    await user.type(nameInput, "Bob Promoted");
    await user.click(screen.getByLabelText("Administrator"));
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(screen.getByTestId("probe")).toHaveTextContent("/users"));
    const putCall = mockFetch.mock.calls.find(
      ([url, init]) => (init as RequestInit | undefined)?.method === "PUT" && url === "/api/v1/users/7",
    );
    expect(JSON.parse((putCall![1] as RequestInit).body as string)).toEqual({
      name: "Bob Promoted",
      email: "bob@example.com",
      roles: ["ADMIN"],
    });
    // The language was untouched — no language PUT rides along.
    expect(
      mockFetch.mock.calls.some(([url]) => url === "/api/v1/users/7/language"),
    ).toBe(false);
  });

  test("a changed language is saved via its own endpoint after the main update", async () => {
    mockGetAndPut(mockFetch);
    const user = userEvent.setup();
    renderEdit();

    const nameInput = (await screen.findByLabelText(/^name( \*)?$/i)) as HTMLInputElement;
    await waitFor(() => expect(nameInput.value).toBe("Bob Basic"));

    await user.click(screen.getByLabelText("Language", { selector: "input" }));
    await user.click(await screen.findByRole("option", { name: "Polski" }));
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(screen.getByTestId("probe")).toHaveTextContent("/users"));
    const putUrls = mockFetch.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT")
      .map(([url]) => url);
    // Its own endpoint, AFTER the main update (a failed save never half-applies).
    expect(putUrls).toEqual(["/api/v1/users/7", "/api/v1/users/7/language"]);
    const langCall = mockFetch.mock.calls.find(([url]) => url === "/api/v1/users/7/language");
    expect(JSON.parse((langCall![1] as RequestInit).body as string)).toEqual({ language: "pl" });
  });

  test("changing the language of one's own account applies it to the UI at once", async () => {
    localStorage.setItem("adder.auth.userId", "7");
    mockGetAndPut(mockFetch);
    const user = userEvent.setup();
    renderEdit();

    const nameInput = (await screen.findByLabelText(/^name( \*)?$/i)) as HTMLInputElement;
    await waitFor(() => expect(nameInput.value).toBe("Bob Basic"));
    try {
      await user.click(screen.getByLabelText("Language", { selector: "input" }));
      await user.click(await screen.findByRole("option", { name: "Polski" }));
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(i18n.resolvedLanguage).toBe("pl"));
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  test("a non-numeric id redirects to the list without fetching the user", () => {
    mockGetAndPut(mockFetch);
    renderEdit("/users/abc/edit");
    expect(screen.getByTestId("probe")).toHaveTextContent("/users");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test("a last-administrator 409 shows its dedicated message", async () => {
    mockGetAndPut(mockFetch, 409, {
      title: "Conflict",
      status: 409,
      detail: "The last administrator cannot be demoted",
    });
    const user = userEvent.setup();
    renderEdit();

    const nameInput = (await screen.findByLabelText(/^name( \*)?$/i)) as HTMLInputElement;
    await waitFor(() => expect(nameInput.value).toBe("Bob Basic"));
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    expect(await screen.findByText(/last administrator cannot be removed/i)).toBeInTheDocument();
    expect(screen.queryByTestId("probe")).not.toBeInTheDocument();
  });

  test("a plain 409 reads as email-in-use", async () => {
    mockGetAndPut(mockFetch, 409);
    const user = userEvent.setup();
    renderEdit();

    const nameInput = (await screen.findByLabelText(/^name( \*)?$/i)) as HTMLInputElement;
    await waitFor(() => expect(nameInput.value).toBe("Bob Basic"));
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    expect(await screen.findByText(/already used by another account/i)).toBeInTheDocument();
  });

  test("assigns an OIDC subject independently of the profile form", async () => {
    mockGetAndPut(mockFetch, 204, null, null, { label: "Okta" });
    const user = userEvent.setup();
    renderEdit();

    const subject = await screen.findByLabelText("OIDC subject");
    await user.type(subject, "00u-user-7");
    await user.click(screen.getByRole("button", { name: "Assign identity" }));

    await screen.findByText("00u-user-7");
    const assignmentCall = mockFetch.mock.calls.find(
      ([url, init]) => url === "/api/v1/users/7/sso" && (init as RequestInit | undefined)?.method === "PUT",
    );
    expect(JSON.parse((assignmentCall![1] as RequestInit).body as string)).toEqual({ subject: "00u-user-7" });
    expect(mockFetch.mock.calls.some(
      ([url, init]) => url === "/api/v1/users/7" && (init as RequestInit | undefined)?.method === "PUT",
    )).toBe(false);
  });

  test("validates and reports a rejected identity assignment", async () => {
    mockGetAndPut(mockFetch, 204, null, null, { label: "Okta" });
    const baseImplementation = mockFetch.getMockImplementation() as (
      url: string, init?: RequestInit
    ) => Promise<Response>;
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/users/7/sso" && init?.method === "PUT") {
        return Promise.resolve(jsonResponse(409, { title: "Conflict", status: 409 }));
      }
      return baseImplementation(url, init);
    });
    const user = userEvent.setup();
    renderEdit();

    const subject = await screen.findByLabelText("OIDC subject");
    await user.type(subject, "not valid");
    expect(await screen.findByText(/printable characters without spaces/i)).toBeInTheDocument();
    await user.clear(subject);
    await user.type(subject, "00u-conflict");
    await user.click(screen.getByRole("button", { name: "Assign identity" }));
    expect(await screen.findByText(/identity cannot be assigned/i)).toBeInTheDocument();
  });

  test("keeps a disabled provider assignment visible and removable", async () => {
    mockGetAndPut(mockFetch, 204, null, {
      issuer: "https://example.okta.com/oauth2/default",
      subject: "00u-existing",
    });
    const user = userEvent.setup();
    renderEdit();

    expect(await screen.findByText("00u-existing")).toBeInTheDocument();
    expect(screen.getByText(/saved assignment remains visible/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove identity" }));
    const dialog = screen.getByRole("dialog", { name: "Remove single sign-on identity?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove identity" }));

    await waitFor(() => expect(screen.queryByText("00u-existing")).not.toBeInTheDocument());
    expect(mockFetch.mock.calls.some(
      ([url, init]) => url === "/api/v1/users/7/sso" && (init as RequestInit | undefined)?.method === "DELETE",
    )).toBe(true);
  });

  test("explains why an administrator cannot receive a new identity", async () => {
    mockGetAndPut(
      mockFetch,
      204,
      null,
      null,
      { label: "Okta" },
      { ...STORED_USER, roles: ["ADMIN"] },
    );
    renderEdit();

    expect(await screen.findByText(/this account signs in with a password/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Assign identity" })).not.toBeInTheDocument();
  });

  test("marks a retained administrator identity inactive", async () => {
    mockGetAndPut(
      mockFetch,
      204,
      null,
      { issuer: "https://example.okta.com", subject: "00u-admin" },
      { label: "Okta" },
      { ...STORED_USER, roles: ["ADMIN"] },
    );
    renderEdit();
    expect(await screen.findByText(/saved identity is inactive/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove identity" })).toBeInTheDocument();
  });

  test("does not mislabel a retained identity when provider status cannot be loaded", async () => {
    mockGetAndPut(mockFetch, 204, null, { issuer: "https://example.okta.com", subject: "00u-7" });
    const baseImplementation = mockFetch.getMockImplementation() as (
      url: string, init?: RequestInit
    ) => Promise<Response>;
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/login/options") {
        return Promise.resolve(jsonResponse(503, { title: "Unavailable", status: 503 }));
      }
      return baseImplementation(url, init);
    });
    renderEdit();
    expect(await screen.findByText(/status could not be loaded/i)).toBeInTheDocument();
    expect(screen.queryByText(/single sign-on is disabled on this deployment/i)).not.toBeInTheDocument();
  });

  test("keeps provider status pending instead of calling it disabled", async () => {
    mockGetAndPut(mockFetch);
    const baseImplementation = mockFetch.getMockImplementation() as (
      url: string, init?: RequestInit
    ) => Promise<Response>;
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/login/options") return new Promise(() => undefined);
      return baseImplementation(url, init);
    });
    renderEdit();
    expect(await screen.findByText("Single sign-on")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: /Loading/ })).toBeInTheDocument();
    expect(screen.queryByText(/single sign-on is disabled on this deployment/i)).not.toBeInTheDocument();
  });

  test("keeps a failed removal in its confirmation until the administrator cancels", async () => {
    mockGetAndPut(mockFetch, 204, null, { issuer: "https://example.okta.com", subject: "00u-7" });
    const baseImplementation = mockFetch.getMockImplementation() as (
      url: string, init?: RequestInit
    ) => Promise<Response>;
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/users/7/sso" && init?.method === "DELETE") {
        return Promise.resolve(jsonResponse(500, { title: "Failure", status: 500 }));
      }
      return baseImplementation(url, init);
    });
    const user = userEvent.setup();
    renderEdit();
    await user.click(await screen.findByRole("button", { name: "Remove identity" }));
    const dialog = screen.getByRole("dialog", { name: "Remove single sign-on identity?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove identity" }));
    expect(await within(dialog).findByText(/removing the identity failed \(500\)/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  test("404 on load shows the not-found alert with a back link", async () => {
    mockFetch.mockImplementation(() => Promise.resolve(jsonResponse(404, { title: "nf", status: 404 })));
    renderEdit();

    expect(await screen.findByText("User not found.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to users/i })).toHaveAttribute("href", "/users");
  });

});
