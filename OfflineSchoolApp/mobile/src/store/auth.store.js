// src/store/auth.store.js — complete fixed file

import { create }       from "zustand";
import * as SecureStore from "expo-secure-store";
import { API_URL }      from "../services/api";
import { appError }     from "../utils/appError";
import { appBuildHeaders, isUpdateRequiredAnswer } from "../config/appBuild";

// ── Safe imports ───────────────────────────────────────────────────────────
let NetInfo = null;
try {
  NetInfo = require("@react-native-community/netinfo").default;
} catch (e) {
  console.warn("NetInfo not available");
}

let DB = null;
try {
  DB = require("../db/dbService").DB;
} catch (e) {
  console.warn("DB not available");
}

// ── Constants ──────────────────────────────────────────────────────────────
const TOKEN_KEY         = "auth_token";
const REFRESH_TOKEN_KEY = "auth_refresh_token";
const USER_KEY          = "user";
const OFFLINE_TOKEN     = "offline_mode";
const ACTIVE_SCHOOL_KEY = "active_school";

// ── Offline sign-in credentials ────────────────────────────────────────────
// PBKDF2-HMAC-SHA256 over expo-crypto (security/passwordHash.js). This used to
// call CryptoJS.PBKDF2, but crypto-js was never installed, so every phone
// stored `password + salt` — the password in clear text. Those old values
// still verify offline; the account's next ONLINE sign-in replaces every copy
// (users tables, device.db) with the new form (docs/14).

// Loaded on first use (it brings in expo-crypto), like the safe imports above.
const passwordHashModule = () => require("../security/passwordHash");

/** The new stored value for `password`, or null if it could not be made. */
const makeCredential = async (password) => {
  try {
    return await passwordHashModule().hashPassword(password);
  } catch (e) {
    console.warn("Offline credentials could not be hashed:", e?.message || String(e));
    return null;
  }
};

// ── User normalizer ────────────────────────────────────────────────────────
const normalizeUser = (user) => {
  if (!user) return user;
  if (!user.schoolId && user.school_id) {
    user.schoolId = user.school_id;
  }
  if (user.enrollmentNo) {
    user.enrollmentNo = user.enrollmentNo.trim().toUpperCase();
  } else {
    user.enrollmentNo = user.enrollmentNo ?? null;
  }
  return user;
};

/**
 * A super_admin's user, with the school they are working inside mirrored in.
 *
 * The account has no school of its own, by design. Every screen and service on
 * the phone reads its school from user.schoolId (about seventy places), so the
 * chosen school is mirrored there — the same arrangement as the web console's
 * enterSchool — and the ordinary admin screens work unchanged. Everyone else
 * is returned untouched.
 */
const withActiveSchool = (user, school) => {
  if (!user || user.role !== "super_admin" || !school?._id) return user;
  return { ...user, schoolId: school._id, school_id: school._id, schoolName: school.name };
};

// ── Module-level sync guard ────────────────────────────────────────────────
let _syncLock        = false;
let _lastSyncAt      = 0;
let _prevSyncAt      = 0;
const MIN_SYNC_GAP_MS = 15_000;

/** Dedupes concurrent upgradeOfflineSession() calls. */
let _upgradeInFlight = null;

/**
 * @param {{force?: boolean}} opts  `force` skips the rate-limit gap. Used by
 *   the reconnect and foreground triggers, which are edge-driven and must not
 *   be swallowed just because a periodic tick happened to run seconds earlier.
 *
 * The gap stamp is provisional: a caller that bails out before doing any real
 * work calls releaseSyncLock(false) and the previous stamp is restored. Without
 * that rollback, every offline tick consumed the whole 15 s budget, so the
 * sync fired the moment the network came back was rejected as "too soon" and
 * the user waited out a full interval before anything uploaded.
 */
export const acquireSyncLock = ({ force = false } = {}) => {
  const now = Date.now();
  if (_syncLock)                                    return false;
  if (!force && now - _lastSyncAt < MIN_SYNC_GAP_MS) return false;
  _syncLock   = true;
  _prevSyncAt = _lastSyncAt;
  _lastSyncAt = now;
  return true;
};

/**
 * @param {boolean} consumed  Pass false when the caller acquired the lock but
 *   did no work (offline, logged out, password wall) so the rate-limit window
 *   is handed back instead of burned.
 */
export const releaseSyncLock = (consumed = true) => {
  _syncLock = false;
  if (!consumed) _lastSyncAt = _prevSyncAt;
};

export const resetSyncLock = () => {
  _syncLock   = false;
  _lastSyncAt = 0;
  _prevSyncAt = 0;
};

// ── Store ──────────────────────────────────────────────────────────────────
/**
 * Remove messages this phone holds for anyone but `keepUserId`.
 *
 * The message store and the guardian portal's cache live in the one shared
 * schoolapp.db, and nothing cleared them between accounts: a pupil who
 * signed in after an admin read the admin's threads with parents from the
 * local store. With an id, that person's own threads are kept (their
 * history stays offline-readable) and every other thread is deleted; with
 * none, everything is. Any guardian portal session is signed out either way,
 * which also clears the portal's cached threads. Never throws: failing to
 * tidy must not fail a sign-in or a sign-out.
 */
async function forgetOtherPeoplesMessages(keepUserId) {
  try {
    const messages = require("../services/message.service");
    if (keepUserId) await messages.purgeNotMine(keepUserId);
    else            await messages.clearLocalMessages();
  } catch (err) {
    console.warn("[auth] clearing other accounts' messages failed:", err?.message);
  }
  try {
    const portal = require("../services/portal.service");
    if (await portal.hasSession()) await portal.signOut();
  } catch (err) {
    console.warn("[auth] signing out the guardian portal failed:", err?.message);
  }
}

/** Per-user local data (docs/40); null if the module cannot load. */
const localData = () => {
  try { return require("../services/perUserData.service"); } catch { return null; }
};

/**
 * Point the app at this account's local data (local only, never the network):
 * its own store if it has completed its first sync, otherwise the shared file.
 * Never throws — a failure leaves the shared file active, today's behaviour.
 */
async function resolveLocalData(user) {
  try { await localData()?.prepareSession(user, { online: false }); }
  catch (err) { console.warn("[auth] local data:", err?.message); }
}

/**
 * Was this phone's local data written by a newer build (docs/40 §8.9)? Read
 * only, offline. An error answers "fine": the guard must never be what stops
 * a phone that has no device.db at all.
 */
async function localDataFormatOk() {
  try {
    const { checkLocalDataFormat } = require("../db/deviceDb");
    return (await checkLocalDataFormat()).ok !== false;
  } catch (err) {
    console.warn("[auth] could not check the local data format:", err?.message);
    return true;
  }
}

/** Would this sign-in need the first full sync of a new per-user store? */
async function needsPreparing(user, online) {
  try { return !!(await localData()?.needsPriming(user, { online })); }
  catch { return false; }
}

/**
 * How many of this account's changes have not reached the server yet — the
 * outbox rows it owns plus queued file uploads (MutationQueue.getStats().unsent,
 * the number the sync strip shows). Null when the outbox cannot be read.
 */
export async function getUnsentCount() {
  try {
    const { MutationQueue } = require("../services/mutationQueue.service");
    const stats = await MutationQueue.getStats();
    return Number(stats?.unsent) || 0;
  } catch (err) {
    console.warn("[auth] could not count unsent changes:", err?.message);
    return null;
  }
}

/** True while the outbox still holds a change that has not reached the server. */
export async function hasPendingUploads() {
  try {
    const { MutationQueue } = require("../services/mutationQueue.service");
    // pendingKeys answers a Set. `.length` on a Set is undefined, and
    // `undefined > 0` is false — so this said "nothing pending" always.
    return (await MutationQueue.pendingKeys("")).size > 0;
  } catch (err) {
    // Unknown is treated as pending: switching is the step that cannot be undone.
    console.warn("[auth] could not read the outbox:", err?.message);
    return true;
  }
}

/**
 * After a super_admin changes school: forget the cached school details and
 * pull the new school from the beginning. The sync cursor is one value for the
 * phone, so without the reset the first pull would ask for the new school's
 * changes since the OLD school's last sync and miss nearly everything.
 */
async function restartSyncForSchool() {
  try {
    const { clearSchoolCache } = require("../services/school.service");
    clearSchoolCache();
  } catch { /* non-critical */ }
  resetSyncLock();
  try {
    const { SyncManager } = require("../services/syncManager");
    await SyncManager.resetLastSync();
    // Started if it was not: a super_admin outside any school had nothing to sync.
    await SyncManager.ensureStarted();
    SyncManager.syncAll({ force: true }).catch((err) =>
      console.warn("[auth] sync after changing school failed:", err?.message)
    );
  } catch (err) {
    console.warn("[auth] restarting sync after changing school failed:", err?.message);
  }
}

export const useAuthStore = create((set, get) => ({
  user:             null,
  token:            null,
  // The refresh token VALUE. Deliberately not named `refreshToken` — that
  // name belongs to the refresh action below, and api.js used to read the
  // action by mistake, which broke token refresh entirely.
  refreshTokenValue: null,
  error:            null,
  syncError:        null,
  isLoading:        false,
  hydrated:         false,
  // ✅ Keep hasInitialized as an alias so any code still reading the old
  //    name also works without needing a find-and-replace across the app.
  hasInitialized:   false,
  profileCompleted: false,
  // The school a super_admin is working inside: { _id, name, code }, or null.
  activeSchool:     null,
  // The server definitively refused to renew this session (refresh token
  // expired / revoked, account or school closed). The session is NOT ended:
  // the person keeps reading what the phone holds, queued work stays in the
  // outbox under this account, and SyncStatusBar asks them to sign in again.
  needsSignIn:       false,
  needsSignInReason: null,
  // "preparing" while a per-user store has its first full sync (docs/40):
  // the layout shows a progress screen instead of any data screen, so nobody
  // reads a half-filled store. "idle" otherwise — always, with the switch off.
  localDataPhase:    "idle",
  // This build may not go on (app/_layout.js shows UpdateRequired instead of
  // any screen, and nothing is sent): "server" — the server answered 426
  // APP_UPDATE_REQUIRED; "local-data-format" — this phone's data was written
  // by a newer build. Nothing is deleted or signed out: the session, the
  // local data and the outbox stay exactly as they are for the updated app.
  updateRequired:       false,
  updateRequiredReason: null,

  /**
   * First full sync of this account's own store, behind the preparing screen.
   * Whatever happens, the phase ends "idle" with either the new store (it
   * completed) or the shared file (it did not) active.
   */
  _prepareLocalData: async (user) => {
    try {
      await localData()?.prepareSession(user, { online: true });
    } catch (err) {
      console.warn("[auth] preparing local data failed:", err?.message);
    } finally {
      set({ localDataPhase: "idle" });
    }
  },

  /** The preparing screen's "use the app now". */
  skipPreparingLocalData: () => {
    localData()?.requestCancelPreparing?.();
  },

  setProfileCompleted: (val) => set({ profileCompleted: val }),

  markUpdateRequired: (reason = "server") => {
    if (get().updateRequired && get().updateRequiredReason === reason) return;
    // A newer build's data outranks a server answer: it cannot be retried away.
    if (get().updateRequiredReason === "local-data-format") return;
    console.log(`⛔ App update required (${reason}) — local data and queued work kept`);
    try {
      const { SyncManager } = require("../services/syncManager");
      SyncManager.destroy();   // stops timers only; nothing is cleared
    } catch { /* not started */ }
    set({ updateRequired: true, updateRequiredReason: reason });
  },
  /** "Check again" after a server refusal. A newer build's data is not retried. */
  clearUpdateRequired: () => {
    if (!get().updateRequired || get().updateRequiredReason !== "server") return;
    set({ updateRequired: false, updateRequiredReason: null });
  },

  markNeedsSignIn: (reason = null) => {
    if (!get().user) return;
    if (get().needsSignIn && get().needsSignInReason === reason) return;
    console.log(`🔒 Session needs sign-in (${reason ?? "refused"}) — queued work kept`);
    set({ needsSignIn: true, needsSignInReason: reason });
  },
  clearNeedsSignIn: () => {
    if (get().needsSignIn) set({ needsSignIn: false, needsSignInReason: null });
  },

  /**
   * The "Sign in again" button. Ends this session so the login screen shows
   * (the layout guard redirects once token is null). The outbox is not
   * touched: its rows belong to this account and drain after the same person
   * signs in again on this phone.
   */
  signInAgain: async () => {
    await get().logout();
    return true;
  },

  // ✅ Set/clear sync error so the UI can warn about stale data
  setSyncError: (msg) => set({ syncError: msg }),
  clearSyncError: () => set({ syncError: null }),

  // ── SET USER ──────────────────────────────────────────────────────────────
  setUser: async (user, token) => {
    try {
      const normalized = withActiveSchool(normalizeUser(user), get().activeSchool);
      await Promise.all([
        SecureStore.setItemAsync(USER_KEY,  JSON.stringify(normalized)),
        SecureStore.setItemAsync(TOKEN_KEY, token || ""),
      ]);
      // ✅ Single atomic set — both flag names updated together
      set({
        user:           normalized,
        token:          token || null,
        hydrated:       true,
        hasInitialized: true,
      });
      return true;
    } catch (err) {
      console.error("setUser failed:", err.message);
      throw err;
    }
  },

  // ── INIT AUTH ─────────────────────────────────────────────────────────────
  initAuth: async () => {
    // Already hydrated — nothing to do
    if (get().hydrated || get().hasInitialized) return !!get().token;

    // Another call is already in flight — wait for it
    if (get().isLoading) {
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if (get().hydrated || get().hasInitialized) return !!get().token;
      }
      // Timed out waiting — force-unblock so the splash doesn't hang
      set({ hydrated: true, hasInitialized: true, isLoading: false });
      return false;
    }

    // Mark loading synchronously before any await so concurrent callers
    // hit the isLoading guard above instead of starting a second read.
    set({ isLoading: true });

    // Before anything is read for an account: data written by a newer build
    // is not opened, changed or sent by this one. The session stays stored.
    if (!(await localDataFormatOk())) {
      set({
        user: null, token: null, hydrated: true, hasInitialized: true, isLoading: false,
        error: null, updateRequired: true, updateRequiredReason: "local-data-format",
      });
      return false;
    }

    try {
      const [token, userJson, storedRefresh, schoolJson] = await Promise.all([
        SecureStore.getItemAsync(TOKEN_KEY),
        SecureStore.getItemAsync(USER_KEY),
        SecureStore.getItemAsync(REFRESH_TOKEN_KEY).catch(() => null),
        SecureStore.getItemAsync(ACTIVE_SCHOOL_KEY).catch(() => null),
      ]);

      console.log("🔑 token from SecureStore:", token ? "found" : "null");
      console.log("👤 userJson from SecureStore:", userJson ? "found" : "null");

      if (!token || !userJson) {
        // ✅ FIX: single set() call — hydrated, hasInitialized, AND
        //    isLoading:false all committed in the same render cycle.
        //    The old code set hydrated:true in the try block and
        //    isLoading:false in finally — two separate set() calls
        //    produced two renders. Between render 1 (hydrated=true,
        //    isLoading=true) and render 2 (isLoading=false) the layout's
        //    authReady formula evaluated to `true && !true = false`,
        //    keeping the spinner visible indefinitely if render 2 was
        //    never scheduled (e.g. the component unmounted in between).
        set({
          user:           null,
          token:          null,
          hydrated:       true,
          hasInitialized: true,
          isLoading:      false,   // ← combined into one set()
          error:          null,
        });
        return false;
      }

      let activeSchool = null;
      try { activeSchool = schoolJson ? JSON.parse(schoolJson) : null; } catch { /* ignore */ }
      const user = withActiveSchool(normalizeUser(JSON.parse(userJson)), activeSchool);

      // Before any screen can read: this account's own store, or the shared file.
      await resolveLocalData(user);
      let online = false;
      try { online = token !== OFFLINE_TOKEN && (NetInfo ? (await NetInfo.fetch()).isConnected !== false : true); }
      catch { online = false; }
      const preparing = await needsPreparing(user, online);

      // ✅ Single atomic set — all fields in one render
      set({
        user,
        token,
        activeSchool: user?.role === "super_admin" ? activeSchool : null,
        refreshTokenValue: storedRefresh || null,
        hydrated:       true,
        hasInitialized: true,
        isLoading:      false,   // ← combined into one set()
        error:          null,
        localDataPhase: preparing ? "preparing" : "idle",
      });
      if (preparing) get()._prepareLocalData(user);
      // Bring the stored permissions up to date in the background — see
      // revalidateUser. Never delays start-up, and skipped offline.
      if (online) setTimeout(() => { get().revalidateUser(); }, 0);
      return true;

    } catch (error) {
      console.error("initAuth error:", error.message);
      // ✅ Single atomic set even on error
      set({
        user:           null,
        token:          null,
        hydrated:       true,
        hasInitialized: true,
        isLoading:      false,   // ← combined into one set()
        error:          error.message,
      });
      return false;
    }
    // ✅ No finally block — every code path above calls set() with
    //    isLoading:false already included, so no double-set needed.
  },

  // ── LOGIN ─────────────────────────────────────────────────────────────────
  login: async (payloadOrIdentifier, legacyPassword) => {
    if (get().isLoading) return false;
    if (get().updateRequiredReason === "local-data-format") return false;

    // Mark loading synchronously before any await
    set({ isLoading: true, error: null, errorKey: null });

    try {
      let email        = null;
      let enrollmentNo = null;
      let password     = null;

      if (typeof payloadOrIdentifier === "string") {
        const identifier = payloadOrIdentifier.trim();
        password         = legacyPassword;
        if (identifier.includes("@")) {
          email = identifier.toLowerCase();
        } else {
          enrollmentNo = identifier.toUpperCase();
        }
      } else {
        const p  = payloadOrIdentifier ?? {};
        password = p.password ?? "";
        if (p.email) {
          email = p.email.trim().toLowerCase();
        } else if (p.enrollmentNo) {
          enrollmentNo = p.enrollmentNo.trim().toUpperCase();
        } else if (p.identifier) {
          const id = p.identifier.trim();
          if (id.includes("@")) {
            email = id.toLowerCase();
          } else {
            enrollmentNo = id.toUpperCase();
          }
        }
      }

      if (!password)               throw appError("svcErr.passwordRequired", "Password is required");
      if (!email && !enrollmentNo) throw appError("svcErr.emailOrEnrollmentRequired", "Email or enrollment number is required");

      const isEnrollment = !!enrollmentNo;
      const requestBody  = isEnrollment
        ? { enrollmentNo, password }
        : { email,        password };

      let isOnline = true;
      if (NetInfo) {
        const net = await NetInfo.fetch();
        isOnline  = net.isConnected;
      }

      let user         = null;
      let token        = null;
      let refreshToken = null;

      // ── Online path ────────────────────────────────────────────────────
      if (isOnline) {
        const res = await fetch(`${API_URL}/auth/login`, {
          method:  "POST",
          headers: { "Content-Type": "application/json", ...appBuildHeaders() },
          body:    JSON.stringify(requestBody),
        });

        const data = await res.json().catch(() => ({}));
        if (isUpdateRequiredAnswer(res.status, data)) {
          get().markUpdateRequired("server");
          throw appError("svcErr.appUpdateRequired", "Update the app to keep syncing.");
        }
        if (!res.ok) {
          throw data.message
            ? new Error(data.message)
            : appError("svcErr.loginFailed", "Login failed");
        }

        user         = normalizeUser(data.user);
        token        = data.token;
        refreshToken = data.refreshToken;

        if (!token || !user?.role) throw appError("svcErr.invalidServerResponse", "Invalid server response");

        // The school's per-user local data switch (docs/40 D7), and — before
        // this session is stored — whether this phone has room for one more
        // account's data (D6: five, and never by evicting unsent work).
        const LD = localData();
        if (LD) {
          await LD.rememberSchoolSwitch(user.schoolId, data?.localData?.perUserLocalData === true).catch(() => {});
          const room = await LD.admitForSignIn(user);
          if (!room?.ok) {
            throw appError(
              "svcErr.deviceFullOfAccounts",
              "This phone already holds unsent work for five other accounts. One of them must sign in and send it before another account can use this phone."
            );
          }
        }

        await Promise.all([
          SecureStore.setItemAsync(TOKEN_KEY,         token),
          SecureStore.setItemAsync(REFRESH_TOKEN_KEY, refreshToken || ""),
          SecureStore.setItemAsync(USER_KEY,          JSON.stringify(user)),
        ]);

        console.log("✅ Session saved to SecureStore");

        // Cache to SQLite for offline use. The new value goes into the active
        // file and device.db, and every older clear-text copy of this
        // account's password on the phone is replaced (or, if the new value
        // could not be made, removed) — never left behind after an online
        // sign-in.
        const cred = await makeCredential(password);
        if (cred && DB) {
          try {
            const { getDatabase } = require("../db/database");
            const { upsertCachedCredential, flushWal } = require("../db/credentialCache");
            const db = await getDatabase();
            const { replacedLegacy } = await upsertCachedCredential(db, user, cred);
            if (replacedLegacy) await flushWal(db);
            console.log("✅ User cached to SQLite");
          } catch (e) {
            console.warn("Offline cache failed:", e?.message || String(e));
          }
        }

        // Per-user local data: credentials also live in device.db, which the
        // offline sign-in reads first once it exists. No-op otherwise.
        try {
          if (cred) await localData()?.saveCredentials(user, cred);
        } catch (e) {
          console.warn("Offline credentials (device) failed:", e?.message || String(e));
        }
        try {
          const LDcopies = localData();
          if (LDcopies) {
            await LDcopies.replaceLegacyCredentialCopies(user, cred);
          } else if (DB) {
            const { getDatabase } = require("../db/database");
            const { replaceLegacyCredential, flushWal } = require("../db/credentialCache");
            const db = await getDatabase();
            if (await replaceLegacyCredential(db, user.id, cred)) await flushWal(db);
          }
        } catch (e) {
          console.warn("Replacing old offline credentials failed:", e?.message || String(e));
        }
      }

      // ── Offline path ───────────────────────────────────────────────────
      else {
        if (!DB) throw appError("svcErr.offlineUnavailable", "Offline mode not available");

        const queryFn = typeof DB.query === "function"
          ? (sql, params) => DB.query(sql, params)
          : async (sql, params) => {
              const { getDatabase } = require("../db/database");
              const db = await getDatabase();
              return db.getAllAsync(sql, params);
            };

        const [column, value] = isEnrollment
          ? ["enrollmentNo", enrollmentNo]
          : ["email",        email];

        const legacyRows = await queryFn(
          `SELECT * FROM users WHERE ${column} = ? LIMIT 1`,
          [value]
        );
        // Per-user local data: device.db holds every account's credentials
        // (copied from `users` before anything relied on them). Either copy
        // may answer; with no device.db this is exactly the query above.
        let deviceRow = null;
        try {
          deviceRow = await localData()?.findCredentials(isEnrollment ? { enrollmentNo } : { email });
        } catch { deviceRow = null; }
        const candidates = [deviceRow, ...(legacyRows ?? [])].filter(Boolean);

        if (!candidates.length) {
          throw isEnrollment
            ? appError(
                "svcErr.noOfflineAccountEnrollment",
                "No offline account found for that enrollment number"
              )
            : appError("svcErr.noOfflineAccount", "No offline account found");
        }

        // Either copy may answer (one may be newer). An old clear-text value
        // verifies too; it is replaced at the next online sign-in.
        let cached = null;
        const tried = new Set();
        for (const r of candidates) {
          if (!r.passwordHash || tried.has(r.passwordHash)) continue;
          tried.add(r.passwordHash);
          if ((await passwordHashModule().verifyPassword(password, r.passwordSalt, r.passwordHash)).ok) { cached = r; break; }
        }

        if (!cached) {
          throw isEnrollment
            ? appError(
                "svcErr.invalidEnrollmentOrPassword",
                "Invalid enrollment number or password"
              )
            : appError("svcErr.invalidCredentials", "Invalid credentials");
        }

        const { passwordSalt, passwordHash, ...safeUser } = cached;
        user  = normalizeUser(safeUser);
        token = OFFLINE_TOKEN;

        // Keep any refresh token from a previous online session for THIS
        // user. It is what lets upgradeOfflineSession() turn this
        // offline-only session into a real one when the network returns —
        // without it, everything queued offline would never sync.
        try {
          const prior = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
          const priorUserJson = await SecureStore.getItemAsync(USER_KEY);
          const priorUser = priorUserJson ? JSON.parse(priorUserJson) : null;
          if (prior && priorUser && String(priorUser.id) === String(user.id)) {
            refreshToken = prior;
          } else if (prior) {
            // Different user — the old refresh token must not be reused.
            await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY).catch(() => {});
          }
        } catch { /* ignore */ }

        await SecureStore.setItemAsync(TOKEN_KEY, token);
        await SecureStore.setItemAsync(USER_KEY,  JSON.stringify(user));
        console.log(
          `✅ Offline session saved to SecureStore${
            refreshToken ? " (upgradeable)" : " (no refresh token — sync needs re-login online)"
          }`
        );
      }

      // A phone is shared. Whatever the previous account left in the
      // message store, and any guardian portal session with its cached
      // threads, belong to somebody else; this person sees neither.
      await forgetOtherPeoplesMessages(String(user?.id ?? user?._id ?? ""));

      resetSyncLock();

      // A sign-in starts outside any school: a super_admin picks one next.
      await SecureStore.deleteItemAsync(ACTIVE_SCHOOL_KEY).catch(() => {});

      // This account's own store if it has one, else the shared file; and
      // whether its first full sync should run now (online, switch on).
      await resolveLocalData(user);
      const preparing = await needsPreparing(user, isOnline && token !== OFFLINE_TOKEN);

      // ✅ Single atomic set — isLoading:false included so the component
      //    only re-renders once after login completes.
      set({
        user,
        token,
        activeSchool: null,
        refreshTokenValue: refreshToken || null,
        hydrated:         true,
        hasInitialized:   true,
        isLoading:        false,   // ← no separate finally needed
        profileCompleted: false,
        error:            null,
        needsSignIn:       false,
        needsSignInReason: null,
        localDataPhase:    preparing ? "preparing" : "idle",
      });
      if (preparing) get()._prepareLocalData(user);
      return true;

    } catch (error) {
      console.error("login error:", error.message);
      // ✅ Single atomic set on error too
      set({
        error:          error.message,
        errorKey:       error.i18nKey ?? null,
        user:           null,
        token:          null,
        isLoading:      false,   // ← combined
        // ✅ Keep hydrated:true on login failure so the splash doesn't
        //    re-appear — the login screen is already visible.
        hydrated:       true,
        hasInitialized: true,
      });
      return false;
    }
    // ✅ No finally block needed — every path sets isLoading:false above.
  },

  // ── UPDATE USER ───────────────────────────────────────────────────────────
  updateUser: async (updatedUser) => {
    try {
      const current    = get().user || {};
      // Re-mirrored: an update carrying the server's copy of a super_admin
      // (schoolId null) must not drop them out of the school they are in.
      const normalized = withActiveSchool(
        normalizeUser({ ...current, ...updatedUser }), get().activeSchool
      );
      await SecureStore.setItemAsync(USER_KEY, JSON.stringify(normalized));
      set({ user: normalized });
      console.log("✅ Store user updated:", normalized.name);
    } catch (err) {
      console.error("updateUser failed:", err.message);
      set((state) => ({
        user: normalizeUser({ ...state.user, ...updatedUser }),
      }));
    }
  },

  // ── REFRESH TOKEN ─────────────────────────────────────────────────────────
  refreshToken: async (currentRefreshToken) => {
    try {
      if (!currentRefreshToken) return false;
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method:  "POST",
        headers: { "Content-Type": "application/json", ...appBuildHeaders() },
        body:    JSON.stringify({ refreshToken: currentRefreshToken }),
      });
      if (res.status === 426) {
        const body = await res.json().catch(() => ({}));
        if (isUpdateRequiredAnswer(res.status, body)) get().markUpdateRequired("server");
        return false;
      }
      if (res.status === 401 || res.status === 403) {
        // A definitive refusal — but never a silent logout: queued work is
        // kept and the person is asked to sign in again.
        const body = await res.json().catch(() => ({}));
        get().markNeedsSignIn(body?.code ?? `HTTP_${res.status}`);
        return false;
      }
      const data = await res.json();
      if (!res.ok || !data.token) return false;
      await SecureStore.setItemAsync(TOKEN_KEY, data.token);
      if (data.localData && get().user?.schoolId) {
        await localData()?.rememberSchoolSwitch(get().user.schoolId, data.localData.perUserLocalData === true).catch(() => {});
      }
      if (data.refreshToken) {
        await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, data.refreshToken);
      }
      set({
        token: data.token,
        ...(data.refreshToken ? { refreshTokenValue: data.refreshToken } : {}),
        needsSignIn:       false,
        needsSignInReason: null,
      });
      // The refresh answer carries the account as the server sees it now —
      // permissions included. It used to be dropped, so the phone kept the
      // list from sign-in for the life of the session.
      await get()._applyServerUser(data.user);
      return true;
    } catch (err) {
      console.error("refreshToken error:", err.message);
      return false;
    }
  },

  // ── REVALIDATE USER ───────────────────────────────────────────────────────
  //
  // The stored user — and with it the permission list every screen gates on
  // (hasPermission) — was only ever written at sign-in. A capability added by
  // an update, or granted or revoked by an administrator, never reached a
  // phone already signed in: the gate read gate.verify as missing and showed
  // passages with no fees to a teacher who holds it. Called at start-up when
  // online and by screens that depend on a recent capability.
  //
  // Skipped for the offline sign-in sentinel (no real token to send). Never
  // throws, never signs out: a failure leaves the stored user exactly as it
  // was, which is what the app did before this existed.
  revalidateUser: async () => {
    const { token } = get();
    if (!token || token === OFFLINE_TOKEN) return false;
    try {
      const res = await fetch(`${API_URL}/auth/me`, {
        headers: { Authorization: `Bearer ${token}`, ...appBuildHeaders() },
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      // Signed out, or signed in as someone else, while the request was out.
      if (get().token !== token) return false;
      return await get()._applyServerUser(data?.user ?? null);
    } catch {
      return false;
    }
  },

  // The server's copy of the signed-in account, merged into the stored one —
  // only when it IS the signed-in account (never another's after a switch).
  // updateUser keeps the school a super_admin is inside.
  _applyServerUser: async (fresh) => {
    const current = get().user;
    const freshId = fresh ? String(fresh._id ?? fresh.id ?? "") : "";
    const currentId = current ? String(current._id ?? current.id ?? "") : "";
    if (!freshId || !currentId || freshId !== currentId) return false;
    await get().updateUser(fresh);
    return true;
  },

  // ── UPGRADE OFFLINE SESSION ───────────────────────────────────────────────
  //
  // A user who logged in while offline holds the sentinel token
  // "offline_mode". isAuthenticated() rejects that sentinel, so SyncManager
  // refuses to run and everything written during the session stays queued
  // forever. This exchanges the sentinel for a real access token as soon as
  // the network is back, using the refresh token kept from the last online
  // session.
  //
  // Returns true when the session is (or has become) a real online session.
  upgradeOfflineSession: async () => {
    const { token, user } = get();
    if (!user)                    return false;
    if (token !== OFFLINE_TOKEN)  return true;   // already a real session

    if (_upgradeInFlight) return _upgradeInFlight;

    _upgradeInFlight = (async () => {
      try {
        if (NetInfo) {
          const net = await NetInfo.fetch();
          if (!net.isConnected) return false;
        }

        const { refreshAccessToken } = require("../services/api");
        const newToken = await refreshAccessToken();

        if (!newToken) {
          console.log(
            "🔒 Offline session could not be upgraded — sign in again to sync queued changes"
          );
          set({
            syncError:
              "Signed in offline. Sign in again while connected to upload your changes.",
          });
          return false;
        }

        // refreshAccessToken already persisted the token and updated
        // `token` / `refreshTokenValue` in the store.
        console.log("🔓 Offline session upgraded to an online session");
        set({ syncError: null });
        resetSyncLock();
        return true;
      } catch (err) {
        console.warn("upgradeOfflineSession failed:", err.message);
        return false;
      } finally {
        _upgradeInFlight = null;
      }
    })();

    return _upgradeInFlight;
  },

  // ── LOGOUT ────────────────────────────────────────────────────────────────
  logout: async () => {
    try {
      const { SyncManager } = require("../services/syncManager");
      SyncManager.destroy();
      console.log("🛑 SyncManager stopped on logout");
    } catch (err) {
      console.warn("SyncManager destroy failed:", err.message);
    }

    try {
      const { clearSchoolCache } = require("../services/school.service");
      clearSchoolCache();
    } catch { /* non-critical */ }

    // Pupil photos are personal data like the roster they came with; the next
    // account on this phone downloads its own (photoCache.service.js).
    try { require("../services/photoCache.service").clearPhotos(); }
    catch { /* non-critical */ }

    // The gate's fee snapshot likewise — before the session's database is let
    // go, so it is this account's copy that is cleared.
    try { await require("../services/gateSnapshot.service").clearSnapshot(); }
    catch { /* non-critical */ }

    // A staff member's own payroll lines, likewise (myPayroll.service.js).
    try { await require("../services/myPayroll.service").clearMyPayroll(); }
    catch { /* non-critical */ }

    resetSyncLock();

    // Per-user local data: wait for the sync to let go of this account's
    // store, then point the app back at the shared file. No-op when the
    // shared file is already active (always, with the switch off).
    try { await localData()?.endSession(); }
    catch (err) { console.warn("[auth] returning to the shared file failed:", err?.message); }

    await get()._clearStorage();

    // Nobody is signed in: no conversation on this phone is anybody's now.
    await forgetOtherPeoplesMessages(null);

    // ✅ Single atomic set — hydrated stays true so the splash doesn't
    //    re-appear; the navigation guard sees token:null and redirects
    //    to /auth/login immediately.
    set({
      user:              null,
      token:             null,
      refreshTokenValue: null,
      hydrated:          true,
      hasInitialized:    true,
      isLoading:         false,
      profileCompleted:  false,
      activeSchool:      null,
      error:             null,
      needsSignIn:       false,
      needsSignInReason: null,
      localDataPhase:    "idle",
    });

    return true;
  },

  // ── ENTER / LEAVE A SCHOOL (super_admin only) ─────────────────────────────
  //
  // Returns { ok: true } or { ok: false, reason }. Refused while changes are
  // waiting to upload: the push names the CURRENT school, so a change made
  // inside one school and sent after switching would be written to the other.
  enterSchool: async (school) => {
    const current = get().user;
    if (!current || current.role !== "super_admin" || !school?._id) {
      return { ok: false, reason: "notSuperAdmin" };
    }
    if (String(current.schoolId ?? "") === String(school._id)) return { ok: true };
    if (await hasPendingUploads()) return { ok: false, reason: "pendingUploads" };

    const activeSchool = {
      _id:  String(school._id),
      name: school.name ?? "",
      code: school.code ?? null,
    };
    const user = withActiveSchool({ ...current }, activeSchool);
    await Promise.all([
      SecureStore.setItemAsync(ACTIVE_SCHOOL_KEY, JSON.stringify(activeSchool)),
      SecureStore.setItemAsync(USER_KEY,          JSON.stringify(user)),
    ]);
    set({ activeSchool, user });
    await restartSyncForSchool();
    return { ok: true };
  },

  leaveSchool: async () => {
    const current = get().user;
    if (!current || current.role !== "super_admin") return { ok: false, reason: "notSuperAdmin" };
    if (await hasPendingUploads()) return { ok: false, reason: "pendingUploads" };

    const user = { ...current, schoolId: null, school_id: null, schoolName: null };
    await Promise.all([
      SecureStore.deleteItemAsync(ACTIVE_SCHOOL_KEY).catch(() => {}),
      SecureStore.setItemAsync(USER_KEY, JSON.stringify(user)),
    ]);
    set({ activeSchool: null, user });
    await restartSyncForSchool();
    return { ok: true };
  },

  // ── CLEAR STORAGE ─────────────────────────────────────────────────────────
  _clearStorage: async () => {
    await Promise.allSettled([
      SecureStore.deleteItemAsync(TOKEN_KEY),
      SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
      SecureStore.deleteItemAsync(USER_KEY),
      SecureStore.deleteItemAsync(ACTIVE_SCHOOL_KEY),
    ]);
  },

  // ── SELECTORS ─────────────────────────────────────────────────────────────
  getUser:         () => get().user,
  getToken:        () => get().token,
  isAuthenticated: () => !!get().user && !!get().token,
  isOnlineMode:    () => get().token !== OFFLINE_TOKEN,
  isStudent:       () => get().user?.role === "student",
}));