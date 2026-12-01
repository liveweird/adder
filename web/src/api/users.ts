// Users API (`/api/v1/users`) — the ADMIN management surface plus the self password change.
// Thin endpoint wrappers: transport (authedFetch/ApiError) in ./http, types from ./schema.

import { buildQuery, jsonRequest, voidRequest } from "./http";
import type { paths } from "./schema";

export type UserPage =
  paths["/api/v1/users"]["get"]["responses"]["200"]["content"]["application/json"];
export type UserDirectoryPage =
  paths["/api/v1/users/directory"]["get"]["responses"]["200"]["content"]["application/json"];
export type UserDirectoryEntry =
  paths["/api/v1/users/directory/{id}"]["get"]["responses"]["200"]["content"]["application/json"];
export type UserResponse =
  paths["/api/v1/users/{id}"]["get"]["responses"]["200"]["content"]["application/json"];
type UserCreateBody =
  paths["/api/v1/users"]["post"]["requestBody"]["content"]["application/json"];
type UserUpdateBody =
  paths["/api/v1/users/{id}"]["put"]["requestBody"]["content"]["application/json"];
type PasswordUpdateBody =
  paths["/api/v1/users/{id}/password"]["put"]["requestBody"]["content"]["application/json"];
type FeaturesUpdateBody =
  paths["/api/v1/users/{id}/features"]["put"]["requestBody"]["content"]["application/json"];
export type Feature = FeaturesUpdateBody["disabledFeatures"][number];
export type UserSsoIdentityResponse =
  paths["/api/v1/users/{id}/sso"]["get"]["responses"]["200"]["content"]["application/json"];
type UserSsoIdentityBody =
  paths["/api/v1/users/{id}/sso"]["put"]["requestBody"]["content"]["application/json"];

type UserListQuery = {
  page: number;
  pageSize: number;
  sort?: string;
  name?: string;
  email?: string;
  role?: string;
  /** Feature-flag state filter — the pair must travel together (the server 400s a lone half). */
  feature?: Feature;
  featureEnabled?: boolean;
};

export async function listUsers(q: UserListQuery): Promise<UserPage> {
  const params = buildQuery({
    page: q.page,
    pageSize: q.pageSize,
    sort: q.sort,
    name: q.name,
    email: q.email,
    role: q.role,
    feature: q.feature,
    // buildQuery would keep `false` (deliberately) — but here false must be SENT too, and
    // undefined omitted, which is exactly its default behavior.
    featureEnabled: q.featureEnabled,
  });
  return jsonRequest<UserPage>(`/api/v1/users?${params}`);
}

type UserDirectoryQuery = {
  /** REQUIRED by the server, 2 to 100 characters after trimming (a shorter term is a 400). */
  q: string;
  page?: number;
  /** At most 20 on this endpoint (its own cap). */
  pageSize?: number;
  sort?: string;
};

/** The member-picker lookup — open to ANY signed-in user, unlike the ADMIN-only `listUsers`. */
export async function searchUserDirectory(q: UserDirectoryQuery): Promise<UserDirectoryPage> {
  const params = buildQuery({ q: q.q, page: q.page, pageSize: q.pageSize, sort: q.sort });
  return jsonRequest<UserDirectoryPage>(`/api/v1/users/directory?${params}`);
}

/**
 * One active person's directory entry `{id, name, email}` — the profile page's header; open to ANY signed-in user. An unknown id and a
 * removed account are the same 404 (no existence disclosure), and it spends the same per-user bucket as the directory list.
 */
export async function getUserDirectoryEntry(id: number): Promise<UserDirectoryEntry> {
  return jsonRequest<UserDirectoryEntry>(`/api/v1/users/directory/${id}`);
}

export async function getUser(id: number): Promise<UserResponse> {
  return jsonRequest<UserResponse>(`/api/v1/users/${id}`);
}

export async function createUser(req: UserCreateBody): Promise<UserResponse> {
  return jsonRequest<UserResponse>("/api/v1/users", {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export async function updateUser(id: number, body: UserUpdateBody): Promise<void> {
  await voidRequest(`/api/v1/users/${id}`, { method: "PUT", body: JSON.stringify(body) });
}

export async function deleteUser(id: number): Promise<void> {
  await voidRequest(`/api/v1/users/${id}`, { method: "DELETE" });
}

export async function getUserSsoIdentity(id: number): Promise<UserSsoIdentityResponse> {
  return jsonRequest<UserSsoIdentityResponse>(`/api/v1/users/${id}/sso`);
}

export async function setUserSsoIdentity(id: number, subject: string): Promise<void> {
  const body: UserSsoIdentityBody = { subject };
  await voidRequest(`/api/v1/users/${id}/sso`, { method: "PUT", body: JSON.stringify(body) });
}

export async function deleteUserSsoIdentity(id: number): Promise<void> {
  await voidRequest(`/api/v1/users/${id}/sso`, { method: "DELETE" });
}

/** Wholesale-replace the user's disabled-feature set (ADMIN only). */
export async function updateUserFeatures(id: number, disabledFeatures: Feature[]): Promise<void> {
  const body: FeaturesUpdateBody = { disabledFeatures };
  return voidRequest(`/api/v1/users/${id}/features`, { method: "PUT", body: JSON.stringify(body) });
}

/** The ONE synced per-user language — the header switcher's fire-and-forget save. */
export async function setUserLanguage(id: number, language: string): Promise<void> {
  await voidRequest(`/api/v1/users/${id}/language`, {
    method: "PUT",
    body: JSON.stringify({ language }),
  });
}

export async function changeUserPassword(id: number, body: PasswordUpdateBody): Promise<void> {
  await voidRequest(`/api/v1/users/${id}/password`, { method: "PUT", body: JSON.stringify(body) });
}
