"use strict";

const { isDeepStrictEqual } = require("node:util");
const FRAGMENT_CAPABILITY = Object.freeze({
  enabled: true, requestRouting: true,
  maxFragments: 1024, maxBytes: 50 * 1024 * 1024, idleTimeoutMs: 30000,
});
const validId = id => typeof id === "string" && id.trim() &&
  id.length <= 128 && !/[\x00-\x1f\x7f]/.test(id);
const validTemplate = id => typeof id === "string" && id.length <= 512 ||
  typeof id === "number" && Number.isFinite(id) ? id : undefined;
const partsKeys = new Set(["index", "total", "htmlFragment"]);
const errorText = {
  INVALID_PAYLOAD: "分片参数无效，整组未交付打印",
  REQUEST_CONFLICT: "分片组身份、元数据或内容冲突，整组未交付打印",
  TOO_LARGE: "分片合计大小超过安全限制，整组未交付打印",
  BUSY: "分片组容量已达上限，整组未交付打印",
  TIMEOUT: "分片等待超时，整组未交付打印",
  RESULT_UNKNOWN: "完整分片入队结果未确认，请人工核对，勿自动重打",
};

// Copy exactly the JSON-like transport values, including Buffers, without
// trusting mutable caller objects or lossy UTF-8 fingerprints. Cap both
// aggregate metadata cost and structural depth before retaining anything.
function metadataSnapshot(data, maxBytes) {
  let bytes = 0, nodes = 0;
  const charge = n => {
    bytes += n;
    if (bytes > maxBytes || ++nodes > 4096) throw Error("metadata limit");
  };
  function copy(value, depth) {
    if (depth > 32) throw Error("metadata depth");
    charge(16);
    if (value == null || typeof value === "boolean" || typeof value === "undefined") return value;
    if (typeof value === "string") { charge(value.length * 2); return value; }
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (Buffer.isBuffer(value)) { charge(value.length); return Buffer.from(value); }
    if (Array.isArray(value)) return value.map(x => copy(x, depth + 1));
    if (typeof value !== "object" || ![null, Object.prototype].includes(Object.getPrototypeOf(value)))
      throw Error("metadata type");
    return Object.fromEntries(Object.keys(value).map(key => {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        throw Error("unsafe metadata key");
      charge(key.length * 2);
      return [key, copy(value[key], depth + 1)];
    }));
  }
  const body = Object.fromEntries(Object.keys(data).filter(k => !partsKeys.has(k)).map(key => [key, data[key]]));
  return { metadata: copy(body, 0), bytes };
}

function createFragmentAssembler({
  idleTimeoutMs = FRAGMENT_CAPABILITY.idleTimeoutMs,
  maxFragments = FRAGMENT_CAPABILITY.maxFragments,
  maxBytes = FRAGMENT_CAPABILITY.maxBytes,
  maxInFlight = 32,
  maxPerSender = 8,
  maxCacheBytes = 128 * 1024 * 1024,
  maxRecords = 8192,
  maxMetadataBytes = 256 * 1024,
  timers = globalThis,
} = {}) {
  // A tombstone is retained until that actual connection generation closes.
  // At capacity we fail closed instead of evicting IDs and reopening replay.
  const connections = new Map();
  let records = 0, inFlight = 0, cacheBytes = 0, extraAliases = 0;
  const key = (...parts) => JSON.stringify(parts);
  function stateFor(connection) {
    let state = connections.get(connection);
    if (!state) {
      state = { byId: new Map(), aliases: new Map(), senderCounts: new Map(), saturated: false, extraAliases: 0 };
      connections.set(connection, state);
    }
    return state;
  }
  function identity(ctx, data) {
    const sender = ctx.transit ? data?.replyId : "";
    if (!validId(data?.id) || ctx.transit && !validId(sender)) return null;
    if (ctx.strict && (!validId(data.routeId) || !validId(data.requestId))) return null;
    return {
      sender, id: data.id,
      requestId: ctx.strict ? data.requestId : null,
      routeId: ctx.strict ? data.routeId : null,
    };
  }
  const identityMatches = (record, stamp) => record.id === stamp.id &&
    record.routeId === stamp.routeId && record.requestId === stamp.requestId &&
    record.sender === stamp.sender;

  function emitError(ctx, identity, templateId, code) {
    if (!ctx.active()) return;
    try {
      ctx.emit("error", {
        msg: errorText[code], code, templateId,
        ...(ctx.transit && { replyId: identity?.sender, id: identity?.id }),
      });
    } catch {}
  }
  function clearTimer(record) {
    if (record.timer != null) timers.clearTimeout(record.timer);
    record.timer = null;
  }
  function closeRecord(record) {
    if (record.closed) return false;
    clearTimer(record);
    if (record.live) {
      inFlight--;
      cacheBytes -= record.memory;
      const n = record.state.senderCounts.get(record.sender) - 1;
      if (n) record.state.senderCounts.set(record.sender, n);
      else record.state.senderCounts.delete(record.sender);
    }
    record.live = false;
    record.closed = true;
    record.memory = 0;
    record.parts = null;
    record.metadata = null;
    record.ctx = null; // Closed receipts never retain fragment/transport closures.
    return true;
  }
  function terminate(record, code) {
    const owner = record.ctx;
    if (closeRecord(record)) emitError(owner, record, record.templateId, code);
    return { status: "rejected", code };
  }
  function findAlias(state, stamp) {
    if (!stamp.routeId) return [];
    return [...new Set([
      state.aliases.get(key(stamp.sender, "route", stamp.routeId)),
      state.aliases.get(key(stamp.sender, "request", stamp.requestId)),
    ].filter(Boolean))];
  }
  function reserve(state, stamp, ctx, data) {
    if (state.saturated || records >= maxRecords) {
      state.saturated = true;
      return null;
    }
    const record = { ...stamp, state, ctx, templateId: validTemplate(data?.templateId),
      closed: false, live: false, count: 0, utf8: 0, memory: 0, timer: null };
    state.byId.set(key(stamp.sender, stamp.id), record);
    if (stamp.routeId) {
      for (const [kind, value] of [["route", stamp.routeId], ["request", stamp.requestId]]) {
        const alias = key(stamp.sender, kind, value);
        if (!state.aliases.has(alias)) state.aliases.set(alias, record);
      }
    }
    records++;
    return record;
  }

  function resetTimer(record) {
    clearTimer(record);
    record.timer = timers.setTimeout(() => terminate(record, "TIMEOUT"), idleTimeoutMs);
    record.timer?.unref?.();
  }
  function receive(ctx, data) {
    if (!ctx.connection || !ctx.active()) return { status: "ignored" };
    const stamp = identity(ctx, data);
    if (!stamp) {
      // If a known relay/local owner sends a malformed packet for an existing
      // ID, retire that assembly; do not allow a valid-looking tail to finish it.
      if (validId(data?.id) && (!ctx.transit || validId(data?.replyId))) {
        const state = stateFor(ctx.connection);
        const sender = ctx.transit ? data.replyId : "";
        const known = state.byId.get(key(sender, data.id));
        if (known && !known.closed) return terminate(known, "INVALID_PAYLOAD");
        if (known) return { status: "ignored" };
        const badStamp = { sender, id: data.id, requestId: null, routeId: null };
        const bad = reserve(state, badStamp, ctx, data);
        if (bad) return terminate(bad, "INVALID_PAYLOAD");
      }
      emitError(ctx, { id: validId(data?.id) ? data.id : undefined,
        sender: ctx.transit && validId(data?.replyId) ? data.replyId : undefined },
        validTemplate(data?.templateId), "INVALID_PAYLOAD");
      return { status: "rejected", code: "INVALID_PAYLOAD" };
    }
    const state = stateFor(ctx.connection);
    let record = state.byId.get(key(stamp.sender, stamp.id));
    if (record && !identityMatches(record, stamp)) {
      // Reusing an ID with a different request/route cannot create a second task.
      if (!record.closed) terminate(record, "REQUEST_CONFLICT");
      if (stamp.routeId && stamp.routeId !== record.routeId) {
        const alias = key(stamp.sender, "route", stamp.routeId);
        const known = state.aliases.get(alias);
        if (known && known !== record && !known.closed) terminate(known, "REQUEST_CONFLICT");
        // A distinct conflicting route receives its own terminal at most once.
        // Extra aliases are bounded globally, and never evicted/reopened.
        if (!known && extraAliases < maxRecords) {
          state.aliases.set(alias, record);
          state.extraAliases++;
          extraAliases++;
          emitError(ctx, stamp, validTemplate(data.templateId), "REQUEST_CONFLICT");
        } else if (!known) state.saturated = true;
      }
      return { status: "rejected", code: "REQUEST_CONFLICT" };
    }
    if (record?.closed) return { status: "ignored" };
    if (!record) {
      const conflicts = findAlias(state, stamp);
      record = reserve(state, stamp, ctx, data);
      if (!record) {
        emitError(ctx, stamp, validTemplate(data.templateId), "BUSY");
        return { status: "rejected", code: "BUSY" };
      }
      if (conflicts.length) {
        const sameRoute = conflicts.some(old => old.routeId === stamp.routeId);
        for (const old of conflicts) {
          if (!old.closed) terminate(old, "REQUEST_CONFLICT");
        }
        if (sameRoute) {
          closeRecord(record);
          return { status: "rejected", code: "REQUEST_CONFLICT" };
        }
        return terminate(record, "REQUEST_CONFLICT");
      }
    }

    if (typeof data !== "object" || Array.isArray(data) ||
        !Number.isSafeInteger(data.total) || data.total < 1 || data.total > maxFragments ||
        !Number.isSafeInteger(data.index) || data.index < 0 || data.index >= data.total ||
        typeof data.htmlFragment !== "string" || Object.hasOwn(data, "html"))
      return terminate(record, "INVALID_PAYLOAD");
    if (record.live && (data.total !== record.total || data.index >= record.total))
      return terminate(record, "REQUEST_CONFLICT");

    let snapshot;
    try { snapshot = metadataSnapshot(data, maxMetadataBytes); }
    catch { return terminate(record, "INVALID_PAYLOAD"); }
    if (!record.live) {
      if (inFlight >= maxInFlight || (state.senderCounts.get(stamp.sender) || 0) >= maxPerSender ||
          cacheBytes + snapshot.bytes > maxCacheBytes)
        return terminate(record, "BUSY");
      record.metadata = snapshot.metadata;
      record.total = data.total;
      record.parts = new Array(record.total);
      record.memory = snapshot.bytes;
      record.live = true;
      state.senderCounts.set(stamp.sender, (state.senderCounts.get(stamp.sender) || 0) + 1);
      inFlight++;
      cacheBytes += snapshot.bytes;
    } else if (!isDeepStrictEqual(record.metadata, snapshot.metadata)) {
      return terminate(record, "REQUEST_CONFLICT");
    }

    const part = data.htmlFragment;
    if (record.parts[data.index] !== undefined) {
      if (record.parts[data.index] !== part)
        return terminate(record, "REQUEST_CONFLICT");
      // Duplicate packets neither advance completeness nor prolong an idle group.
      return { status: "duplicate" };
    }
    const bytes = Buffer.byteLength(part, "utf8");
    // UTF-16 halves may straddle fragments in existing Web senders. A valid pair
    // costs 4 UTF-8 bytes when joined, vs 3+3 separately. Allow only the bounded
    // worst-case overcount during assembly, then enforce the exact joined size.
    if (record.utf8 + bytes > maxBytes + 2 * (record.total - 1))
      return terminate(record, "TOO_LARGE");
    const charge = 32 + part.length * 2;
    if (cacheBytes + charge > maxCacheBytes)
      return terminate(record, "BUSY");
    record.parts[data.index] = part;
    record.count++;
    record.utf8 += bytes;
    record.memory += charge;
    cacheBytes += charge;
    if (record.count !== record.total) {
      resetTimer(record);
      return { status: "accepted" };
    }
    const html = record.parts.join("");
    if (!html.length) return terminate(record, "INVALID_PAYLOAD");
    if (Buffer.byteLength(html, "utf8") > maxBytes)
      return terminate(record, "TOO_LARGE");
    const payload = { ...record.metadata, html };
    if (!ctx.strict) {
      delete payload.routeId;
      delete payload.requestId;
    }
    const owner = record.ctx;
    closeRecord(record);
    // Closing before dispatch ensures immediate replays cannot enqueue twice,
    // even if queue callbacks are synchronous. Do not cancel or retry native work.
    if (!owner.active()) return { status: "ignored" };
    try { owner.enqueue(payload); }
    catch {
      emitError(owner, record, record.templateId, "RESULT_UNKNOWN");
      return { status: "rejected", code: "RESULT_UNKNOWN" };
    }
    return { status: "queued" };
  }

  function abort(ctx, data) {
    // Only a negotiated relay command, never a direct Web command.
    if (!ctx.transit || !ctx.strict || !ctx.connection || !ctx.active()) return false;
    const stamp = identity(ctx, data);
    if (!stamp) return false;
    const state = stateFor(ctx.connection);
    const record = state.byId.get(key(stamp.sender, stamp.id));
    if (record) return identityMatches(record, stamp) && closeRecord(record);
    if (findAlias(state, stamp).length) return false;
    const tombstone = reserve(state, stamp, ctx, data);
    return !!tombstone && closeRecord(tombstone);
  }
  function disconnect(connection) {
    const state = connections.get(connection);
    if (!state) return;
    for (const record of state.byId.values()) closeRecord(record);
    records -= state.byId.size;
    extraAliases -= state.extraAliases;
    connections.delete(connection);
  }
  const stats = () => ({ connections: connections.size, records, inFlight, cacheBytes });
  return { receive, abort, disconnect, stats };
}

module.exports = { FRAGMENT_CAPABILITY, createFragmentAssembler };
