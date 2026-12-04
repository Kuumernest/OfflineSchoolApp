"use strict";

const PRESET_DESCRIPTORS = Object.freeze([
  Object.freeze({
    id: "classic",
    name: "Classic report card",
    description: "The standard card: official header, blue title band, full subject table.",
  }),
  Object.freeze({
    id: "compact",
    name: "Compact report card",
    description: "The same card in smaller type and tighter spacing, to fit a long subject list on one page.",
  }),
  Object.freeze({
    id: "clear",
    name: "Clear report card",
    description: "Larger type and black-and-white bands — easiest to read and to photocopy.",
  }),
]);

module.exports = { PRESET_DESCRIPTORS };
