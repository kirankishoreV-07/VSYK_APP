import i18n from './i18n';
import { supabase } from './supabase';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || '';

const REQUEST_TIMEOUT_MS = 15_000;

/** Error from the VSYK backend. status 0 means the server was never reached. */
export class ApiError extends Error {
    constructor(message: string, public readonly status: number, public readonly data: any = {}) {
        super(message);
        this.name = 'ApiError';
    }
}

/** Turn a failed fetch into something a customer can act on. */
function connectionError(error: any): ApiError {
    if (__DEV__) console.warn(`[api] ${API_BASE_URL} unreachable:`, error?.message || error);
    return new ApiError(
        i18n.t(error?.name === 'AbortError' ? 'errors.serverSlow' : 'errors.noConnection'),
        0,
    );
}

async function postJson<T>(
    path: string,
    payload: unknown,
    headers: Record<string, string>,
    timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
    if (!API_BASE_URL) {
        throw new ApiError(i18n.t('errors.serverProblem'), 0);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;

    try {
        response = await fetch(`${API_BASE_URL}${path}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload ?? {}),
            signal: controller.signal,
        });
    } catch (error: any) {
        throw connectionError(error);
    } finally {
        clearTimeout(timeout);
    }

    const responseText = await response.text();
    let data: any = {};
    if (responseText) {
        try {
            data = JSON.parse(responseText);
        } catch {
            if (!response.ok) {
                throw new ApiError(i18n.t('errors.serverProblem'), response.status);
            }
            throw new ApiError(i18n.t('errors.serverProblem'), response.status);
        }
    }

    if (!response.ok) {
        throw new ApiError(data?.error || i18n.t('errors.serverProblem'), response.status, data);
    }
    return data as T;
}

export async function apiPost<T>(path: string, payload: unknown): Promise<T> {
    return postJson<T>(path, payload, { 'Content-Type': 'application/json' });
}

/**
 * POST to an admin-only backend route with the current admin's real
 * Supabase Auth session attached as a Bearer token — the backend verifies
 * this JWT belongs to a row in admin_users (same check RLS uses) before
 * running the request. Admin credentials must never be embedded in the app.
 */
export async function apiPostAdmin<T>(path: string, payload: unknown): Promise<T> {
    if (!API_BASE_URL) {
        throw new ApiError(i18n.t('errors.serverProblem'), 0);
    }
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) {
        throw new Error('Your admin session has expired. Please log in again.');
    }

    return postJson<T>(path, payload, {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
    });
}

async function adminRequest<T>(method: 'GET' | 'DELETE', path: string, payload?: unknown): Promise<T> {
    if (!API_BASE_URL) {
        throw new ApiError(i18n.t('errors.serverProblem'), 0);
    }
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) {
        throw new Error('Your admin session has expired. Please log in again.');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    let response: Response;
    try {
        response = await fetch(`${API_BASE_URL}${path}`, {
            method,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: payload === undefined ? undefined : JSON.stringify(payload),
            signal: controller.signal,
        });
    } catch (error: any) {
        throw connectionError(error);
    } finally {
        clearTimeout(timeout);
    }

    const responseText = await response.text();
    let data: any = {};
    if (responseText) {
        try {
            data = JSON.parse(responseText);
        } catch {
            throw new ApiError(i18n.t('errors.serverProblem'), response.status);
        }
    }
    if (!response.ok) throw new ApiError(data?.error || i18n.t('errors.serverProblem'), response.status, data);
    return data as T;
}

export function apiGetAdmin<T>(path: string): Promise<T> {
    return adminRequest<T>('GET', path);
}

export function apiDeleteAdmin<T>(path: string, payload: unknown): Promise<T> {
    return adminRequest<T>('DELETE', path, payload);
}

/**
 * POST with the current authenticated Supabase session attached as a Bearer
 * token. Required for server-authoritative endpoints (payments) that resolve
 * the caller's identity from the JWT rather than trusting client-sent ids.
 */
export async function apiPostAuthed<T>(path: string, payload: unknown, timeoutMs?: number): Promise<T> {
    if (!API_BASE_URL) {
        throw new ApiError(i18n.t('errors.serverProblem'), 0);
    }
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) {
        throw new ApiError(i18n.t('errors.notAuthenticated'), 401);
    }

    return postJson<T>(path, payload, {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
    }, timeoutMs);
}

/** GET with the current session attached (staff screens). */
export async function apiGetAuthed<T>(path: string): Promise<T> {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new ApiError(i18n.t('errors.notAuthenticated'), 401);
    return adminRequest<T>('GET', path);
}
