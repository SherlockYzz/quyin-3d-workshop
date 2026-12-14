/**
 * Extensible Instrument Plugin Registry.
 */

import { BUILTIN_INSTRUMENT_DEFS } from './defs.js';

const registryMap = new Map();
const orderedIds = [];

export function registerInstrument(def) {
  if (!def || !def.id) throw new Error('Instrument definition requires an id');
  if (!registryMap.has(def.id)) orderedIds.push(def.id);
  registryMap.set(def.id, def);
  return def;
}

BUILTIN_INSTRUMENT_DEFS.forEach(registerInstrument);

export function hasInstrument(id) {
  return registryMap.has(id);
}

export function getInstrument(id) {
  return registryMap.get(id) || registryMap.get('piano');
}

export function getInstrumentIds() {
  return [...orderedIds];
}

export function listInstruments() {
  return orderedIds.map(id => registryMap.get(id));
}

export function getInstMidis(id) {
  return getInstrument(id)?.samples?.all || [];
}

export function getInstCoreMidis(id) {
  return getInstrument(id)?.samples?.core || getInstMidis(id);
}

export function getInstExtMidis(id) {
  return getInstrument(id)?.samples?.ext || [];
}
