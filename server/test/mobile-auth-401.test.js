const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { registerHooks } = require("node:module");

const secureStore = new Map();
globalThis.__mockSecureStore = secureStore;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "expo-secure-store") {
      return { shortCircuit: true, url: "mock:expo-secure-store" };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "mock:expo-secure-store") {
      return {
        shortCircuit: true,
        format: "module",
        source: `
          export async function getItemAsync(key) {
            return globalThis.__mockSecureStore.get(key) ?? null;
          }
          export async function setItemAsync(key, value) {
            globalThis.__mockSecureStore.set(key, value);
          }
          export async function deleteItemAsync(key) {
            globalThis.__mockSecureStore.delete(key);
          }
        `,
      };
    }
    return next(url, context);
  },
});

const mobileApiPath = path.resolve(__dirname, "../../mobile/services/api.ts");

test("mobile api.ts 401 handling: registered user clears stored auth and triggers redirect; guest shows expired state without calling /auth/guest", async () => {
  const api = await import(mobileApiPath);
  const originalFetch = globalThis.fetch;

  try {
    // 1. Registered user receives 401
    secureStore.clear();
    secureStore.set(api.TOKEN_KEY, "expired-mobile-jwt");
    secureStore.set(api.USER_KEY, JSON.stringify({ id: "1", email: "u@example.com" }));
    api.setTokenGetter(async () => "expired-mobile-jwt");

    const events = [];
    api.setUnauthorizedHandler((kind) => {
      events.push(kind);
    });

    const fetchCalls = [];
    globalThis.fetch = async (url, init) => {
      fetchCalls.push({ url: String(url), method: init?.method || "GET" });
      return {
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({ error: "Unauthorized. Invalid token." }),
      };
    };

    await assert.rejects(() => api.fetchTasks(), api.RegisteredSessionExpiredError);
    assert.deepEqual(events, ["registered"]);
    assert.equal(secureStore.has(api.TOKEN_KEY), false);
    assert.equal(secureStore.has(api.USER_KEY), false);
    assert.equal(fetchCalls.some((c) => c.url.includes("/auth/guest")), false);

    // 2. Guest user receives 401 -> must NOT auto-call POST /auth/guest
    events.length = 0;
    fetchCalls.length = 0;
    api.setTokenGetter(null);
    secureStore.set(api.GUEST_TOKEN_KEY, "expired-guest-jwt");

    await assert.rejects(() => api.fetchTasks(), api.GuestSessionExpiredError);
    assert.deepEqual(events, ["guest"]);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url.endsWith("/api/tasks"), true);
    assert.equal(fetchCalls.some((c) => c.url.includes("/auth/guest")), false);
    assert.equal(secureStore.get(api.GUEST_TOKEN_KEY), "expired-guest-jwt");

    // 3. Explicit resetGuestSession clears the expired guest token
    await api.resetGuestSession();
    assert.equal(secureStore.has(api.GUEST_TOKEN_KEY), false);
  } finally {
    globalThis.fetch = originalFetch;
    api.setTokenGetter(null);
    api.setUnauthorizedHandler(null);
  }
});
