import * as SecureStore from 'expo-secure-store';

const API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3000';
export const TOKEN_KEY = 'geomind_jwt';
export const USER_KEY = 'geomind_user';
export const GUEST_TOKEN_KEY = 'geomind_guest_token';

export class RegisteredSessionExpiredError extends Error {
  constructor() {
    super('Session expired. Please sign in again.');
    this.name = 'RegisteredSessionExpiredError';
  }
}

export class GuestSessionExpiredError extends Error {
  constructor() {
    super('Guest session expired. Sign in or start a new guest session to continue.');
    this.name = 'GuestSessionExpiredError';
  }
}

export let getAuthToken: (() => Promise<string | null>) | null = null;
export const setTokenGetter = (getter: (() => Promise<string | null>) | null) => {
  getAuthToken = getter;
};

type UnauthorizedKind = 'registered' | 'guest';
let onUnauthorized: ((kind: UnauthorizedKind) => void | Promise<void>) | null = null;
export const setUnauthorizedHandler = (
  handler: ((kind: UnauthorizedKind) => void | Promise<void>) | null
) => {
  onUnauthorized = handler;
};

let cachedGuestToken: string | null = null;

export async function resetGuestSession(): Promise<void> {
  cachedGuestToken = null;
  await SecureStore.deleteItemAsync(GUEST_TOKEN_KEY);
}

async function clearStoredRegisteredAuth(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(TOKEN_KEY),
    SecureStore.deleteItemAsync(USER_KEY),
  ]);
}

async function getOrCreateGuestToken(): Promise<string> {
  if (cachedGuestToken) return cachedGuestToken;

  const stored = await SecureStore.getItemAsync(GUEST_TOKEN_KEY);
  if (stored) {
    cachedGuestToken = stored;
    return stored;
  }

  const res = await fetch(`${API_URL}/auth/guest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new Error(`Guest session initialization failed (${res.status})`);
  }
  const data = await res.json();
  if (!data?.token) {
    throw new Error('Guest session response missing token');
  }
  cachedGuestToken = data.token;
  await SecureStore.setItemAsync(GUEST_TOKEN_KEY, data.token);
  return data.token;
}

async function resolveAuth(): Promise<{ kind: UnauthorizedKind; token: string }> {
  if (getAuthToken) {
    const token = await getAuthToken();
    if (token) {
      return { kind: 'registered', token };
    }
  }
  const guestToken = await getOrCreateGuestToken();
  return { kind: 'guest', token: guestToken };
}

/**
 * Single centralized fetch wrapper for all authenticated API calls.
 * Handles 401 in one place without auto-reissuing guest identities.
 */
async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { kind, token } = await resolveAuth();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${token}`,
  };

  const res = await fetch(`${API_URL}${path}`, { ...init, headers });

  if (res.status === 401) {
    // TODO(commit-9-refresh-tokens): Attempt refresh-token rotation before expiring the session.
    if (kind === 'registered') {
      await clearStoredRegisteredAuth();
      if (onUnauthorized) {
        await onUnauthorized('registered');
      }
      throw new RegisteredSessionExpiredError();
    }

    // Guest: do NOT call POST /auth/guest again automatically — that would issue
    // a new guest_<uuid> and orphan tasks created under the expired guest session.
    if (onUnauthorized) {
      await onUnauthorized('guest');
    }
    throw new GuestSessionExpiredError();
  }

  return res;
}

export interface Task {
  id: string;
  text: string;
  raw_text?: string;
  category: 'grocery' | 'pharmacy' | 'clothing' | 'general';
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'triggered' | 'completed';
  triggered_at?: string;
  created_at: string;
  radius_meters?: number;
}

async function handleResponse(res: Response, action: string) {
  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      detail = body.error || body.detail || JSON.stringify(body);
    } catch { detail = res.statusText; }
    throw new Error(`${action} failed (${res.status}): ${detail}`);
  }
  return res;
}

export async function fetchTasks(): Promise<Task[]> {
  const res = await apiFetch('/api/tasks');
  await handleResponse(res, 'Fetch tasks');
  const data = await res.json();
  return data.map((t: any): Task => ({
    id: String(t.id),
    text: t.raw_text || t.text,
    raw_text: t.raw_text,
    category: t.category || 'general',
    priority: t.priority || 'medium',
    status: t.status || 'pending',
    triggered_at: t.triggered_at,
    created_at: t.created_at || new Date().toISOString(),
    radius_meters: t.radius_meters || 2000,
  }));
}

export async function createTask(text: string, priority: string, category?: string): Promise<Task> {
  const res = await apiFetch('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({ text, priority, category_override: category }),
  });
  await handleResponse(res, 'Create task');
  const data = await res.json();
  return {
    id: String(data.id),
    text: data.raw_text || text,
    category: data.category || 'general',
    priority: (priority as Task['priority']) || 'medium',
    status: 'pending',
    created_at: new Date().toISOString(),
    radius_meters: 2000,
  };
}

export async function deleteTask(id: string): Promise<void> {
  const res = await apiFetch(`/api/tasks/${id}`, {
    method: 'DELETE',
  });
  await handleResponse(res, 'Delete task');
}

export async function markTaskComplete(id: string, chosenStore?: string | null, rating?: number | null): Promise<void> {
  const res = await apiFetch(`/api/tasks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      status: 'completed',
      chosen_store: chosenStore || null,
      rating: rating ?? null,
    }),
  });
  await handleResponse(res, 'Complete task');
}

export async function sendLocationCheck(lat: number, lng: number) {
  try {
    const res = await apiFetch('/location', {
      method: 'POST',
      body: JSON.stringify({ lat, lng }),
    });
    if (!res.ok) return null;
    return res.json();
  } catch (e) {
    if (e instanceof RegisteredSessionExpiredError || e instanceof GuestSessionExpiredError) {
      throw e;
    }
    return null;
  }
}

export async function sendMLFeedback(taskId: string, text: string, category: string, storeName: string | null, rating: number) {
  try {
    const res = await apiFetch('/api/feedback', {
      method: 'POST',
      body: JSON.stringify({
        task_id: taskId,
        text,
        chosen_category: category,
        chosen_store: storeName,
        rating,
      }),
    });
    if (!res.ok) {
      console.warn('ML feedback failed:', res.status);
    }
  } catch (e) {
    // ML feedback is non-critical — log but don't throw
    console.warn('ML feedback error:', e);
  }
}

export async function predictCategory(text: string): Promise<string | null> {
  try {
    const res = await apiFetch('/api/predict', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.category || null;
  } catch { return null; }
}
