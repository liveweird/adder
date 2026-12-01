import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse } from "../test/http";
import {
  changeUserPassword,
  createUser,
  deleteUser,
  deleteUserSsoIdentity,
  getUser,
  getUserDirectoryEntry,
  getUserSsoIdentity,
  listUsers,
  searchUserDirectory,
  setUserSsoIdentity,
  updateUser,
} from "./users";

type FetchMock = ReturnType<typeof vi.fn>;

describe("users API wrappers", () => {
  let mockFetch: FetchMock;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
    localStorage.setItem("adder.auth.token", "fake-token");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const lastCall = () => mockFetch.mock.calls.at(-1) as [string, RequestInit];

  test("listUsers assembles the full query string", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { items: [], page: 3, pageSize: 40, total: 0 }));
    await listUsers({
      page: 3,
      pageSize: 40,
      sort: "-email",
      name: "ali",
      email: "example.com",
      role: "ADMIN",
    });
    expect(lastCall()[0]).toBe(
      "/api/v1/users?page=3&pageSize=40&sort=-email&name=ali&email=example.com&role=ADMIN",
    );
  });

  test("listUsers omits absent filters", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { items: [], page: 1, pageSize: 20, total: 0 }));
    await listUsers({ page: 1, pageSize: 20 });
    expect(lastCall()[0]).toBe("/api/v1/users?page=1&pageSize=20");
  });

  test("getUser GETs the id path", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse(200, { id: 2, name: "Bob", email: "bob@example.com", roles: [] }),
    );
    await getUser(2);
    const [url, init] = lastCall();
    expect(url).toBe("/api/v1/users/2");
    expect(init.method).toBeUndefined(); // GET
  });

  test("createUser POSTs the new-user body", async () => {
    const body = { name: "Bob", email: "bob@example.com", password: "p".repeat(16), roles: [] };
    mockFetch.mockResolvedValue(jsonResponse(201, { id: 2, ...body }));
    await createUser(body);
    const [url, init] = lastCall();
    expect(url).toBe("/api/v1/users");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(body);
  });

  test("updateUser PUTs the changed fields to the id path", async () => {
    const body = { name: "Bobby", email: "bobby@example.com", roles: ["ADMIN" as const] };
    mockFetch.mockResolvedValue(new Response(null, { status: 204 }));
    await updateUser(2, body);
    const [url, init] = lastCall();
    expect(url).toBe("/api/v1/users/2");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual(body);
  });

  test("deleteUser DELETEs the id path", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 204 }));
    await deleteUser(2);
    const [url, init] = lastCall();
    expect(url).toBe("/api/v1/users/2");
    expect(init.method).toBe("DELETE");
  });

  test("single sign-on identity wrappers use the dedicated user resource", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(200, {
      identity: { issuer: "https://example.okta.com", subject: "00u-7" },
    }));
    await expect(getUserSsoIdentity(7)).resolves.toEqual({
      identity: { issuer: "https://example.okta.com", subject: "00u-7" },
    });
    expect(lastCall()[0]).toBe("/api/v1/users/7/sso");

    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await setUserSsoIdentity(7, "00u-new");
    expect(lastCall()[0]).toBe("/api/v1/users/7/sso");
    expect(lastCall()[1].method).toBe("PUT");
    expect(JSON.parse(lastCall()[1].body as string)).toEqual({ subject: "00u-new" });

    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await deleteUserSsoIdentity(7);
    expect(lastCall()[0]).toBe("/api/v1/users/7/sso");
    expect(lastCall()[1].method).toBe("DELETE");
  });

  test("changeUserPassword PUTs the password body to the nested path", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 204 }));
    await changeUserPassword(2, { password: "new-password-123" });
    const [url, init] = lastCall();
    expect(url).toBe("/api/v1/users/2/password");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ password: "new-password-123" });
  });

  test("searchUserDirectory sends the required term with the paging and sort, omitting what is unset", async () => {
    mockFetch.mockImplementation(() => Promise.resolve(jsonResponse(200, { items: [], page: 1, pageSize: 20, total: 0 })));
    await searchUserDirectory({ q: "ali ce", page: 1, pageSize: 20, sort: "name" });
    expect(lastCall()[0]).toBe("/api/v1/users/directory?q=ali+ce&page=1&pageSize=20&sort=name");
    await searchUserDirectory({ q: "bo" });
    expect(lastCall()[0]).toBe("/api/v1/users/directory?q=bo");
  });

  test("getUserDirectoryEntry reads one active person by id", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { id: 7, name: "Ada", email: "ada@example.test" }));
    await expect(getUserDirectoryEntry(7)).resolves.toEqual({ id: 7, name: "Ada", email: "ada@example.test" });
    expect(lastCall()[0]).toBe("/api/v1/users/directory/7");
  });
});
