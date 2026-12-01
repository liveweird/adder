import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse } from "../test/http";
import { PROBLEM_TYPES } from "../utils/problems";
import {
  ApiError,
  authedFetch,
  buildQuery,
  isTimeoutError,
  jsonRequest,
  queryRetryDelay,
  shouldRetryQuery,
  safeJson,
  timeoutSignal,
  voidRequest,
} from "./http";
import {
  exchangeSsoCode,
  login,
  loginOptions,
  logout,
  isMfaChallenge,
  SessionChangedError,
  ssoReturnLocation,
  startSsoLogin,
  verifyMfa,
} from "./auth";
import {
  TOKEN_KEY,
  clearSession,
  getRefreshToken,
  getRoles,
  getToken,
  getUserId,
  isAdmin,
  persistSession,
} from "./session";
import { getDisabledFeatures, hasFeature } from "./session";
import i18n from "../i18n";

const SESSION = {
  token: "access-1",
  expiresAt: 1,
  refreshToken: "refresh-1",
  refreshExpiresAt: 2,
  userId: 7,
  roles: ["ADMIN" as const],
  disabledFeatures: [],
  language: "en" as const,
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

describe("session", () => {
  test("persistSession applies the stored language to the UI and skips a language-less payload", async () => {
    persistSession({ ...SESSION, language: "pl" });
    await vi.waitFor(() => expect(i18n.resolvedLanguage).toBe("pl"));
    // A mid-deploy older server sends no language — the UI stays untouched.
    persistSession({ ...SESSION, language: undefined as unknown as "en" });
    expect(i18n.resolvedLanguage).toBe("pl");
    await i18n.changeLanguage("en");
  });

  test("persistSession stores the pair, roles, and userId; clearSession removes them", () => {
    persistSession(SESSION);
    expect(getToken()).toBe("access-1");
    expect(getRefreshToken()).toBe("refresh-1");
    expect(getRoles()).toEqual(["ADMIN"]);
    expect(getUserId()).toBe(7);
    expect(isAdmin()).toBe(true);

    clearSession();
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
    expect(getRoles()).toEqual([]);
    expect(getUserId()).toBeNull();
    expect(isAdmin()).toBe(false);
  });

  test("corrupt stored roles and userId degrade to safe defaults", () => {
    localStorage.setItem("adder.auth.roles", "{not json");
    localStorage.setItem("adder.auth.userId", "NaN-ish");
    expect(getRoles()).toEqual([]);
    expect(getUserId()).toBeNull();
  });

  test("disabled features persist with the session and drive hasFeature", () => {
    persistSession({ ...SESSION, disabledFeatures: ["MFA"] });
    expect(getDisabledFeatures()).toEqual(["MFA"]);
    expect(hasFeature("MFA")).toBe(false);

    persistSession(SESSION); // empty set = full access
    expect(hasFeature("MFA")).toBe(true);

    // Corrupt storage degrades to the safe default (everything enabled).
    localStorage.setItem("adder.auth.disabledFeatures", "{not json");
    expect(getDisabledFeatures()).toEqual([]);
    expect(hasFeature("MFA")).toBe(true);
  });

  test("stored roles or flags that are valid JSON but not an array degrade to the safe defaults", () => {
    localStorage.setItem("adder.auth.roles", JSON.stringify({ ADMIN: true }));
    localStorage.setItem("adder.auth.disabledFeatures", JSON.stringify("MFA"));
    expect(getRoles()).toEqual([]);
    expect(getDisabledFeatures()).toEqual([]);
  });

  test("unknown role names are filtered out", () => {
    localStorage.setItem("adder.auth.roles", JSON.stringify(["ADMIN", "SUPERUSER"]));
    expect(getRoles()).toEqual(["ADMIN"]);
  });
});

describe("ApiError and helpers", () => {
  test("detail and instance surface RFC 7807 fields when present", () => {
    const err = new ApiError(409, { title: "Conflict", status: 409, detail: "Duplicate", instance: "/x" });
    expect(err.status).toBe(409);
    expect(err.detail).toBe("Duplicate");
    expect(err.instance).toBe("/x");
    expect(new ApiError(500, null).detail).toBeUndefined();
  });

  test("type surfaces the RFC 7807 type URI when present", () => {
    expect(new ApiError(409, { type: "urn:adder:problem:x", status: 409 }).type).toBe("urn:adder:problem:x");
    expect(new ApiError(409, { type: 7 }).type).toBeUndefined();
    expect(new ApiError(500, null).type).toBeUndefined();
  });

  test("keys surfaces the workflow keys of a problem, and nothing else", () => {
    expect(new ApiError(409, { keys: ["done", "wont-do"] }).keys).toEqual(["done", "wont-do"]);
    expect(new ApiError(409, { keys: ["done", 7, null] }).keys).toEqual(["done"]);
    expect(new ApiError(409, { keys: "done" }).keys).toEqual([]);
    expect(new ApiError(409, {}).keys).toEqual([]);
    expect(new ApiError(500, null).keys).toEqual([]);
    const err = new ApiError(409, { keys: ["done"] });
    expect(err.keys).toBe(err.keys);
  });

  test("shouldRetryQuery never retries a 4xx and caps transient retries at two", () => {
    expect(shouldRetryQuery(0, new ApiError(403, null))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError(500, null))).toBe(true);
    expect(shouldRetryQuery(1, new Error("network"))).toBe(true);
    expect(shouldRetryQuery(2, new Error("network"))).toBe(false);
    // The other 429s (a bucket, `room-busy`, `search-busy`) are still refusals to show.
    expect(shouldRetryQuery(0, new ApiError(429, { type: PROBLEM_TYPES.searchBusy }))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError(429, null))).toBe(false);
  });

  test("a read refused for load (read-busy, read-timeout) is retried ONCE, and only as a 429", () => {
    for (const type of [PROBLEM_TYPES.readBusy, PROBLEM_TYPES.readTimeout]) {
      expect(shouldRetryQuery(0, new ApiError(429, { type }))).toBe(true);
      expect(shouldRetryQuery(1, new ApiError(429, { type }))).toBe(false);
      expect(shouldRetryQuery(0, new ApiError(403, { type }))).toBe(false);
    }
  });

  test("queryRetryDelay waits the Retry-After of a load refusal, within its cap and jitter, and backs off the rest as TanStack does", () => {
    const busy = (retryAfterMs: number | null) => new ApiError(429, { type: PROBLEM_TYPES.readBusy }, retryAfterMs);
    for (let n = 0; n < 20; n++) {
      expect(queryRetryDelay(0, busy(2_000))).toBeGreaterThanOrEqual(2_000);
      expect(queryRetryDelay(0, busy(2_000))).toBeLessThan(3_000);
      expect(queryRetryDelay(0, busy(null))).toBeGreaterThanOrEqual(1_000);
      expect(queryRetryDelay(0, busy(0))).toBeGreaterThanOrEqual(1_000);
      expect(queryRetryDelay(0, busy(60_000))).toBeLessThan(6_000);
    }
    expect(queryRetryDelay(0, new Error("network"))).toBe(1_000);
    expect(queryRetryDelay(2, new ApiError(500, null))).toBe(4_000);
    expect(queryRetryDelay(9, new Error("network"))).toBe(30_000);
  });

  test("safeJson returns null for a non-JSON body", async () => {
    expect(await safeJson(new Response("<html>", { status: 502 }))).toBeNull();
    expect(await safeJson(jsonResponse(400, { a: 1 }))).toEqual({ a: 1 });
  });

  test("buildQuery skips absent values but keeps false and 0", () => {
    expect(buildQuery({ a: "x", b: null, c: undefined, d: "", e: false, f: 0 })).toBe("a=x&e=false&f=0");
  });

  test("buildQuery repeats the key per non-empty array entry and drops an empty array", () => {
    expect(buildQuery({ k: ["a", "", "b"], none: [] })).toBe("k=a&k=b");
  });

  test("isTimeoutError matches only the transport deadline rejection", () => {
    expect(isTimeoutError(new DOMException("t", "TimeoutError"))).toBe(true);
    expect(isTimeoutError(new Error("t"))).toBe(false);
  });

  test("timeoutSignal is an AbortSignal where supported", () => {
    const signal = timeoutSignal();
    if (typeof AbortSignal.timeout === "function") expect(signal).toBeInstanceOf(AbortSignal);
    else expect(signal).toBeUndefined();
  });
});

describe("authedFetch", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const fetchMock = () => fetch as unknown as ReturnType<typeof vi.fn>;

  test("a protected request after sign-out returns 401 locally without sending a request", async () => {
    persistSession(SESSION);
    clearSession();
    fetchMock().mockResolvedValueOnce(jsonResponse(401, {}));

    expect((await authedFetch("/api/v1/rooms")).status).toBe(401);
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  test("sends the bearer and returns the response", async () => {
    persistSession(SESSION);
    fetchMock().mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(200);
    const [url, init] = fetchMock().mock.calls[0];
    expect(url).toBe("/api/v1/thing");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer access-1");
  });

  test("a 401 triggers one silent refresh and a retry with the new token", async () => {
    persistSession(SESSION);
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(200, { ...SESSION, token: "access-2", refreshToken: "refresh-2" }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(200);
    expect(getToken()).toBe("access-2");
    const retryInit = fetchMock().mock.calls[2][1];
    expect(new Headers(retryInit.headers).get("Authorization")).toBe("Bearer access-2");
  });

  test("a rejected refresh clears the session", async () => {
    persistSession(SESSION);
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(401, {}));

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(401);
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
  });

  // Refresh tokens rotate (each works once): tabs sharing one session race on /refresh and the
  // loser is rejected. It must adopt the pair the winner stored, not sign the user out.
  test("a refresh rejected because another tab rotated the pair adopts that pair and retries", async () => {
    persistSession(SESSION);
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockImplementationOnce(async () => {
        // The other tab's /refresh won and published its pair while ours was in flight.
        localStorage.setItem(TOKEN_KEY, "access-2");
        localStorage.setItem("adder.auth.refreshToken", "refresh-2");
        return jsonResponse(401, {});
      })
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(200);
    expect(getToken()).toBe("access-2");
    expect(getRefreshToken()).toBe("refresh-2");
    const [refreshUrl, refreshInit] = fetchMock().mock.calls[1];
    expect(refreshUrl).toBe("/api/v1/refresh");
    expect(JSON.parse(String(refreshInit.body))).toEqual({ refreshToken: "refresh-1" });
    const retryInit = fetchMock().mock.calls[2][1];
    expect(new Headers(retryInit.headers).get("Authorization")).toBe("Bearer access-2");
  });

  test("a pair rotated by another tab while this one waits for the refresh lock is used without a /refresh call", async () => {
    persistSession(SESSION);
    vi.stubGlobal("navigator", {
      ...navigator,
      locks: {
        request: async (_name: string, work: () => Promise<unknown>) => {
          localStorage.setItem(TOKEN_KEY, "access-2");
          localStorage.setItem("adder.auth.refreshToken", "refresh-2");
          return work();
        },
      },
    });
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(200);
    expect(fetchMock()).toHaveBeenCalledTimes(2); // the request and its retry; the old token is never replayed
    const retryInit = fetchMock().mock.calls[1][1];
    expect(new Headers(retryInit.headers).get("Authorization")).toBe("Bearer access-2");
    expect(getRefreshToken()).toBe("refresh-2");
  });

  test("a refresh whose Web Lock cannot be acquired still runs, unserialised", async () => {
    persistSession(SESSION);
    vi.stubGlobal("navigator", {
      ...navigator,
      locks: { request: () => Promise.reject(new DOMException("denied", "SecurityError")) },
    });
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(200, { ...SESSION, token: "access-2", refreshToken: "refresh-2" }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(200);
    expect(fetchMock().mock.calls[1][0]).toBe("/api/v1/refresh");
    expect(getToken()).toBe("access-2");
  });

  test("a rejected refresh does not adopt a different login that replaced the session in another tab", async () => {
    persistSession(SESSION);
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockImplementationOnce(async () => {
        localStorage.setItem(TOKEN_KEY, "access-other");
        localStorage.setItem("adder.auth.refreshToken", "refresh-other");
        localStorage.setItem("adder.auth.sessionIdentity", "another-login");
        return jsonResponse(401, {});
      });

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(401);
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(getToken()).toBe("access-other"); // the newer login is left alone: neither cleared nor used
  });

  test("a transient refresh failure keeps the session", async () => {
    persistSession(SESSION);
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(503, {}));

    const res = await authedFetch("/api/v1/thing");

    expect(res.status).toBe(401);
    expect(getToken()).toBe("access-1");
    expect(getRefreshToken()).toBe("refresh-1");
  });

  test("jsonRequest parses the body and voidRequest throws ApiError on failure", async () => {
    persistSession(SESSION);
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(200, { hello: "world" }))
      .mockResolvedValueOnce(jsonResponse(404, { title: "Not Found", status: 404, detail: "gone" }));

    await expect(jsonRequest<{ hello: string }>("/api/v1/thing")).resolves.toEqual({ hello: "world" });
    await expect(voidRequest("/api/v1/thing", { method: "PUT", body: "{}" })).rejects.toMatchObject({
      status: 404,
      detail: "gone",
    });
  });
});

describe("auth flows", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const fetchMock = () => fetch as unknown as ReturnType<typeof vi.fn>;

  test("login persists the session on 200", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse(200, SESSION));
    const data = await login({ email: "a@test", password: "pw" });
    expect(isMfaChallenge(data)).toBe(false);
    if (!isMfaChallenge(data)) expect(data.token).toBe("access-1");
    expect(getToken()).toBe("access-1");
    expect(isAdmin()).toBe(true);
  });

  test("reads public login options and exchanges an SSO code without publishing it", async () => {
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(200, { sso: { label: "Okta" } }))
      .mockResolvedValueOnce(jsonResponse(200, SESSION));

    await expect(loginOptions()).resolves.toEqual({ sso: { label: "Okta" } });
    await expect(exchangeSsoCode("handoff-1")).resolves.toEqual(SESSION);
    expect(getToken()).toBeNull();
    const [url, init] = fetchMock().mock.calls.at(-1)!;
    expect(url).toBe("/api/v1/login/sso/exchange");
    expect(JSON.parse(String(init.body))).toEqual({ code: "handoff-1" });
  });

  test("SSO exchange rejects server errors and a response that lost its session boundary", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse(401, { title: "Unauthorized", status: 401 }));
    await expect(exchangeSsoCode("expired")).rejects.toBeInstanceOf(ApiError);

    const response = deferred<Response>();
    fetchMock().mockReturnValueOnce(response.promise);
    const pending = exchangeSsoCode("stale");
    clearSession();
    response.resolve(jsonResponse(200, SESSION));
    await expect(pending).rejects.toBeInstanceOf(SessionChangedError);
  });

  test("SSO return paths stay same-origin after URL normalization", () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
    startSsoLogin({ pathname: "/rooms", search: "?q=mine", hash: "#latest" });
    expect(assign).toHaveBeenCalledWith("/api/v1/login/sso/start");
    expect(ssoReturnLocation(false)).toBe("/rooms?q=mine#latest");
    expect(ssoReturnLocation(true)).toBe("/rooms?q=mine#latest");
    expect(ssoReturnLocation(false)).toBeNull();

    startSsoLogin({ pathname: "/.//example.test/escape" });
    expect(ssoReturnLocation(true)).toBeNull();
    startSsoLogin({ pathname: "//example.test/escape" });
    expect(ssoReturnLocation(true)).toBeNull();
    assign.mockRestore();
  });

  test("a late login response cannot replace a newer session", async () => {
    const loginResponse = deferred<Response>();
    fetchMock().mockReturnValueOnce(loginResponse.promise);
    const pendingLogin = login({ email: "a@test", password: "pw" });
    persistSession({ ...SESSION, token: "access-b", refreshToken: "refresh-b" });

    loginResponse.resolve(jsonResponse(200, SESSION));
    await expect(pendingLogin).resolves.toEqual(SESSION);
    expect(getToken()).toBe("access-b");
    expect(getRefreshToken()).toBe("refresh-b");
  });

  test("an MFA challenge starts no session; verifyMfa persists the pair", async () => {
    fetchMock().mockResolvedValueOnce(
      jsonResponse(200, { mfaRequired: true, challengeId: "ch-1", expiresAt: 99 }),
    );
    const data = await login({ email: "a@test", password: "pw" });
    expect(isMfaChallenge(data)).toBe(true);
    expect(getToken()).toBeNull();

    fetchMock().mockResolvedValueOnce(jsonResponse(200, SESSION));
    const tokens = await verifyMfa("ch-1", "123456");
    expect(tokens.token).toBe("access-1");
    expect(getToken()).toBe("access-1");
    const [url, init] = fetchMock().mock.calls.at(-1)!;
    expect(url).toBe("/api/v1/login/mfa");
    expect(JSON.parse((init as { body: string }).body)).toEqual({ challengeId: "ch-1", code: "123456" });
  });

  test("a late MFA verification response cannot replace a newer session", async () => {
    const verifyResponse = deferred<Response>();
    fetchMock().mockReturnValueOnce(verifyResponse.promise);
    const pendingVerify = verifyMfa("ch-1", "123456");
    persistSession({ ...SESSION, token: "access-b", refreshToken: "refresh-b" });

    verifyResponse.resolve(jsonResponse(200, SESSION));
    await expect(pendingVerify).resolves.toEqual(SESSION);
    expect(getToken()).toBe("access-b");
    expect(getRefreshToken()).toBe("refresh-b");
  });

  test("login throws ApiError with the response body on 401", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse(401, { title: "Unauthorized", status: 401 }));
    await expect(login({ email: "a@test", password: "bad" })).rejects.toBeInstanceOf(ApiError);
    expect(getToken()).toBeNull();
  });

  test("logout revokes server-side and clears the session even when the revoke fails", async () => {
    persistSession(SESSION);
    fetchMock().mockRejectedValueOnce(new Error("offline"));
    await logout();
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
  });

  test("logout invalidates locally before revocation and its delayed completion cannot clear a new login", async () => {
    const revokeResponse = deferred<Response>();
    persistSession(SESSION);
    fetchMock().mockReturnValueOnce(revokeResponse.promise);

    const pendingLogout = logout();
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
    const [, init] = fetchMock().mock.calls[0];
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer access-1");
    expect(JSON.parse(String(init.body))).toEqual({ refreshToken: "refresh-1" });

    persistSession({ ...SESSION, token: "access-b", refreshToken: "refresh-b" });
    revokeResponse.resolve(new Response(null, { status: 204 }));
    await pendingLogout;

    expect(getToken()).toBe("access-b");
    expect(getRefreshToken()).toBe("refresh-b");
  });

  test("logout with an expired access token refreshes and revokes the NEW pair", async () => {
    persistSession(SESSION);
    fetchMock()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(200, { ...SESSION, token: "access-2", refreshToken: "refresh-2" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await logout();

    expect(fetchMock()).toHaveBeenCalledTimes(3);
    const [refreshUrl, refreshInit] = fetchMock().mock.calls[1];
    expect(refreshUrl).toBe("/api/v1/refresh");
    expect(JSON.parse(String(refreshInit.body))).toEqual({ refreshToken: "refresh-1" });
    const [logoutUrl, retryInit] = fetchMock().mock.calls[2];
    expect(logoutUrl).toBe("/api/v1/logout");
    expect(new Headers(retryInit.headers).get("Authorization")).toBe("Bearer access-2");
    expect(JSON.parse(String(retryInit.body))).toEqual({ refreshToken: "refresh-2" });
    // The renewed pair is used for that one call and discarded: the session stays signed out.
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
  });

  test("logout still signs out locally when the refresh it needs is rejected or fails", async () => {
    persistSession(SESSION);
    fetchMock().mockResolvedValueOnce(jsonResponse(401, {})).mockResolvedValueOnce(jsonResponse(401, {}));
    await logout();
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();

    persistSession(SESSION);
    fetchMock().mockResolvedValueOnce(jsonResponse(401, {})).mockRejectedValueOnce(new Error("offline"));
    await expect(logout()).resolves.toBeUndefined();
    expect(getToken()).toBeNull();
  });

  test("logout without a stored token is a no-op fetch-wise", async () => {
    localStorage.setItem(TOKEN_KEY, "");
    clearSession();
    await logout();
    expect(fetchMock()).not.toHaveBeenCalled();
  });
});
