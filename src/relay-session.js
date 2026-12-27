"use strict";

// Relay sockets reconnect in place. Capture the receiving connection, not just the mutable socket.
const sessions = new WeakMap();
const queuedReplies = new WeakMap();
function session(socket) {
  if (!socket?.id || !socket.connected || socket !== global.SOCKET_CLIENT) return null;
  let value = sessions.get(socket);
  if (!value || value.id !== socket.id || value.engine !== socket.io?.engine) {
    value = { id: socket.id, engine: socket.io?.engine, routing: false };
    sessions.set(socket, value);
  }
  return value;
}
function bindRelaySession(socket) {
  socket.on("serverInfo", info => {
    const current = session(socket);
    if (!current) return;
    current.routing = Array.isArray(info?.protocolVersions) &&
      info.protocolVersions.includes(2) && info.features?.requestRouting === true;
    current.queueStatusSupported = info?.features?.queueDeadlines?.status === true;
    current.refreshSupported = current.routing && info?.features?.refreshPrinterList?.requestRouting === true;
    current.binarySupported = current.routing && info?.features?.binaryChunks?.enabled === true && info.features.binaryChunks.requestRouting === true;
    current.binaryLimits = current.binarySupported ? info.features.binaryChunks : null;
    current.maxPacketBytes = Number.isSafeInteger(info?.limits?.maxPacketBytes) && info.limits.maxPacketBytes > 0 ? info.limits.maxPacketBytes : 1000000;
    current.events = Array.isArray(info?.features?.routedEvents) ?
      new Set(info.features.routedEvents) : null;
  });
  socket.on("disconnect", () => sessions.delete(socket));
}
function relayEndpoint(socket, task, operation) {
  const owner = session(socket);
  const active = () => !!owner && session(socket) === owner;
  const { routeId, requestId, replyId } = task || {};
  const explicitlyAdvertised = !!(owner?.routing && owner.events?.has(operation));
  const v2 = !!(owner?.routing && operation &&
    (operation === "printByFragments" ? explicitlyAdvertised : !owner.events || owner.events.has(operation)) &&
    [routeId, requestId, replyId].every(id => typeof id === "string" && id.trim() && id.length <= 128));
  return {
    id: owner?.id, active, v2, generation: owner, negotiated: !!owner?.routing, explicitlyAdvertised,
    queueStatusSupported: !!owner?.queueStatusSupported, refreshSupported: !!owner?.refreshSupported,
    binarySupported: !!owner?.binarySupported, binaryLimits: owner?.binaryLimits, maxPacketBytes: owner?.maxPacketBytes,
    emit(event, first, ...rest) {
      if (!active()) return false;
      if (v2) first = { ...first, routeId, requestId, replyId };
      // Unlike volatile.emit, retain normal ordering/writability semantics. Socket.IO can move
      // an event into its offline buffer when ping expiry is detected *during* emit. Never let
      // that exact receipt cross into another connection. Do not touch any unrelated packet.
      const buffer = socket.sendBuffer;
      const index = buffer?.length;
      socket.emit(event, first, ...rest);
      const pending = buffer?.[index];
      if (pending && pending.data?.[0] === event && pending.data[1] === first) {
        buffer.splice(index, 1);
        return false;
      }
      return true;
    },
  };
}
function captureQueuedEndpoint(payload, socket, event, pinnedEndpoint) {
  if (pinnedEndpoint) queuedReplies.set(payload, pinnedEndpoint);
  else if (payload.clientType === "transit" || payload.clientType === "client") {
    const endpoint = relayEndpoint(socket, payload, event);
    queuedReplies.set(payload, endpoint);
  }
}
function hasQueuedEndpoint(payload) {
  return queuedReplies.has(payload);
}
function queuedEndpoint(payload) {
  const endpoint = queuedReplies.get(payload);
  return endpoint?.active() ? endpoint : null;
}
function emitTaskResult(socket, event, payload, status, code) {
  // Preserve v1 packet shape and never call UNKNOWN a definite execution failure.
  const coded = socket?.v2 && (status === "unknown" || code) ? { ...payload, code: status === "unknown" ? "RESULT_UNKNOWN" : code } : payload;
  socket?.emit(event, coded);
}
module.exports = { bindRelaySession, relayEndpoint, captureQueuedEndpoint, hasQueuedEndpoint, queuedEndpoint, emitTaskResult };
