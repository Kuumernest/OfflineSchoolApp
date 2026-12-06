// mobile/src/utils/gatePermissions.js
"use strict";

/**
 * The gate's capabilities, as the phone reads them — keys and default roles
 * from backend/src/config/permissions.js:259-268 (roles.js: ADMIN_ROLES,
 * TEACHING_ROLES). The role lists only answer for a session stored before the
 * permission list shipped; hasPermission trusts the server's list otherwise.
 * The server checks every request itself (backend/src/routes/gate.routes.js).
 */

import { hasPermission } from "./authHelpers";

const TEACHING_ROLES = ["super_admin", "school_admin", "teacher"];
const ADMIN_ROLES    = ["super_admin", "school_admin"];

/** Open the gate screen, record passages (router.use, gate.routes.js:34). */
export const canScanGate = () => {
  try { return hasPermission("gate.scan", TEACHING_ROLES); } catch { return false; }
};

/** Issue and revoke gate passes — administrators, not delegable (gate.routes.js:46). */
export const canAuthorizeGate = () => {
  try { return hasPermission("gate.authorize", ADMIN_ROLES); } catch { return false; }
};
