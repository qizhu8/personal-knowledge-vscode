const LEASE_MS = 30_000;
const identity = /^[a-zA-Z0-9_-]{1,64}\/[a-f0-9-]{36}$/;

/** @typedef {{id:string, label:string, working:boolean, parentId?:string}} CaffeinateChat */
/** @typedef {{schema:"pkm.caffeinate/v1", sourceId:string, sequence:number, chats:CaffeinateChat[]}} Snapshot */
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const record = value => !!value && typeof value === "object" && !Array.isArray(value);

/** @param {unknown} value @returns {asserts value is Snapshot} */
function validateSnapshot(value) {
  if (!record(value) || value.schema !== "pkm.caffeinate/v1" || typeof value.sourceId !== "string"
    || !/^[a-f0-9-]{36}$/.test(value.sourceId) || typeof value.sequence !== "number" || !Number.isSafeInteger(value.sequence) || value.sequence < 0
    || !Array.isArray(value.chats) || value.chats.length > 5000) throw new Error("Invalid PKM Caffeinate snapshot.");
  const ids = new Set();
  for (const chat of value.chats) {
    if (!record(chat) || typeof chat.id !== "string" || !identity.test(chat.id) || ids.has(chat.id)
      || typeof chat.label !== "string" || chat.label.length > 120 || typeof chat.working !== "boolean"
      || chat.parentId !== undefined && (typeof chat.parentId !== "string" || !identity.test(chat.parentId))) {
      throw new Error("Invalid or duplicate PKM Caffeinate Chat.");
    }
    ids.add(chat.id);
  }
}

/** @param {string} mode @param {string[]} selected @param {CaffeinateChat[]} chats */
function protection(mode, selected, chats) {
  if (!["off", "working", "infinite", "selected"].includes(mode)
    || !Array.isArray(selected) || selected.some(id => typeof id !== "string" || !identity.test(id))) {
    throw new Error("Invalid PKM Caffeinate configuration.");
  }
  const children = new Map(), working = new Set(), covered = new Set();
  for (const chat of chats) {
    if (chat.working) working.add(chat.id);
    if (chat.parentId) {
      if (!children.has(chat.parentId)) children.set(chat.parentId, new Set());
      children.get(chat.parentId).add(chat.id);
    }
  }
  const pending = mode === "selected" ? [...selected] : [];
  while (pending.length) {
    const id = pending.pop();
    if (covered.has(id)) continue;
    covered.add(id);
    for (const child of children.get(id) || []) pending.push(child);
  }
  const active = [...working].filter(id => mode === "working" || covered.has(id));
  return { desired: mode === "infinite" || mode !== "off" && active.length > 0, active };
}

class CaffeinateLeases {
  constructor(now = Date.now) {
    this.now = now;
    /** @type {Map<string, {sequence:number,at:number,chats:CaffeinateChat[]}>} */
    this.sources = new Map();
  }
  expire() {
    for (const [id, source] of this.sources) {
      if (this.now() - source.at >= LEASE_MS && !source.chats.some(chat => chat.working)) this.sources.delete(id);
    }
  }
  /** @param {unknown} snapshot */
  accept(snapshot) {
    validateSnapshot(snapshot);
    this.expire();
    const previous = this.sources.get(snapshot.sourceId);
    if (previous && snapshot.sequence <= previous.sequence) throw new Error("Stale PKM Caffeinate snapshot.");
    const others = [...this.sources].filter(([id]) => id !== snapshot.sourceId);
    if (others.length >= 32 || others.reduce((n, [, source]) => n + source.chats.length, snapshot.chats.length) > 10_000) {
      throw new Error("PKM Caffeinate source capacity exceeded.");
    }
    this.sources.set(snapshot.sourceId, { sequence: snapshot.sequence, at: this.now(),
      chats: snapshot.chats.map(chat => ({ id: chat.id, label: chat.label, working: chat.working,
        ...(chat.parentId ? { parentId: chat.parentId } : {}) })) });
  }
  chats() {
    this.expire();
    /** @type {Map<string,CaffeinateChat>} */
    const fresh = new Map();
    /** @type {Map<string,CaffeinateChat>} */
    const stale = new Map();
    for (const source of this.sources.values()) {
      for (const chat of source.chats) {
        if (this.now() - source.at >= LEASE_MS) { stale.set(chat.id, chat); continue; }
        const previous = fresh.get(chat.id);
        fresh.set(chat.id, { ...chat, working: chat.working || !!previous?.working });
      }
    }
    return [...stale.values()].filter(chat => !fresh.has(chat.id)).concat([...fresh.values()]);
  }
  unknown() {
    const fresh = new Set(), stale = new Set();
    for (const source of this.sources.values()) for (const chat of source.chats) {
      if (this.now() - source.at < LEASE_MS) fresh.add(chat.id);
      else if (chat.working) stale.add(chat.id);
    }
    return [...stale].filter(id => !fresh.has(id));
  }
  clearStale() {
    for (const [id, source] of this.sources) if (this.now() - source.at >= LEASE_MS) this.sources.delete(id);
  }
}

module.exports = { LEASE_MS, CaffeinateLeases, protection };
