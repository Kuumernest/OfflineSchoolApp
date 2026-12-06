"use strict";

const readIfMatch = (req) => {
  const raw = req.get?.("If-Match") ?? req.headers?.["if-match"];
  if (raw === undefined || raw === null || raw === "") return { provided: false };
  const millis = Date.parse(String(raw));
  if (!Number.isFinite(millis)) return { provided: true, invalid: true };
  return { provided: true, updatedAt: new Date(millis) };
};

const filterForVersion = (filter, precondition) => (
  precondition?.provided && precondition.updatedAt
    ? { ...filter, updatedAt: precondition.updatedAt }
    : filter
);

const versionedUpdate = (update, precondition) => {
  if (!precondition?.provided || !precondition.updatedAt) return update;
  const updatedAt = new Date(Math.max(Date.now(), precondition.updatedAt.getTime() + 1));
  if (Object.keys(update).some((key) => key.startsWith("$"))) {
    return { ...update, $set: { ...update.$set, updatedAt } };
  }
  return { ...update, updatedAt };
};

const versionedOptions = (options, precondition) => (
  precondition?.provided ? { ...options, timestamps: false } : options
);

const sendVersionConflict = (res, current) => res.status(412).json({
  success: false,
  code: "VERSION_CONFLICT",
  message: "This record changed on the server. Review it before applying your changes.",
  current,
});

const sendInvalidIfMatch = (res) => res.status(400).json({
  success: false,
  code: "INVALID_IF_MATCH",
  message: "If-Match must contain a valid server updatedAt timestamp.",
});

module.exports = {
  readIfMatch,
  filterForVersion,
  versionedUpdate,
  versionedOptions,
  sendVersionConflict,
  sendInvalidIfMatch,
};
