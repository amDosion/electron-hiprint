"use strict";

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { v7: uuidv7 } = require("uuid");

const DEFAULT_EXPORT_ALLOWED_EXTENSIONS = [
  ".pdf",
  ".doc",
  ".docx",
  ".rtf",
  ".odt",
  ".xls",
  ".xlsx",
  ".xlsm",
  ".csv",
  ".tsv",
  ".ppt",
  ".pptx",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
  ".tif",
  ".tiff",
  ".txt",
  ".md",
  ".json",
  ".xml",
  ".zip",
];
const BLOCKED_EXPORT_EXTENSIONS = new Set([
  ".apk",
  ".app",
  ".com",
  ".cpl",
  ".dll",
  ".exe",
  ".bat",
  ".cmd",
  ".msi",
  ".ps1",
  ".vbs",
  ".vb",
  ".vbe",
  ".js",
  ".jse",
  ".jar",
  ".lnk",
  ".reg",
  ".scr",
  ".sh",
  ".wsf",
]);
const RESERVED_WINDOWS_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

function normalizeExtension(value) {
  const text = String(value || "")
    .trim()
    .toLowerCase();
  if (!text) return "";
  return text.startsWith(".") ? text : `.${text}`;
}

const MAX_RECEIPTS = 4096;
const receiptsByConnection = new WeakMap();
const POLICIES = new Set(["fail", "rename", "overwrite"]);

function normalizeExportDirectoryConfig(rawConfig) {
  const raw = rawConfig || {};
  const allowedExtensions = Array.isArray(raw.allowedExtensions)
    ? raw.allowedExtensions.filter(x => typeof x === "string").map(normalizeExtension).filter(Boolean)
    : DEFAULT_EXPORT_ALLOWED_EXTENSIONS;
  const maxBytes = raw.maxBytes === undefined ? 52428800 : Number(raw.maxBytes);
  return {
    enabled: raw.enabled === true,
    path: typeof raw.path === "string" ? raw.path.trim() : "",
    displayName: typeof raw.displayName === "string" ? raw.displayName.trim() : "",
    maxBytes: Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 0,
    allowedExtensions: Array.from(new Set(allowedExtensions)),
    conflictPolicy: POLICIES.has(raw.conflictPolicy) ? raw.conflictPolicy :
      raw.conflictPolicy === undefined ? "rename" : "fail",
  };
}

function getExportCapability(rawConfig) {
  const config = normalizeExportDirectoryConfig(rawConfig);
  // A configured display label is not a raw filesystem location.
  const fallback = path.basename(config.path);
  const safeLabel = label => !!label && !/[\/:\x00-\x1f]/.test(label) && !label.includes("\\") &&
    label !== "." && label !== "..";
  return {
    enabled: config.enabled && !!config.path && config.maxBytes > 0,
    displayName: safeLabel(config.displayName) ? config.displayName : safeLabel(fallback) ? fallback : "Shared export",
    maxBytes: config.maxBytes,
    allowedExtensions: config.allowedExtensions.filter(extension => !BLOCKED_EXPORT_EXTENSIONS.has(extension)),
    conflictPolicy: config.conflictPolicy,
  };
}

function createExportError(code, message) {
  return Object.assign(new Error(message), { code, exportError: true });
}
const fail = (code, message) => { throw createExportError(code, message); };
const validId = value => typeof value === "string" && value.trim() &&
  value.length <= 128 && !/[\x00-\x1f\x7f]/.test(value);
const reservedBase = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$|clock\$)$/i;

function sanitizeExportFileName(fileName) {
  if (typeof fileName !== "string" || !fileName)
    fail("FILE_NAME_REQUIRED", "文件名不能为空");
  if (fileName !== fileName.trim() || /[. ]$/.test(fileName) ||
      /[\x00-\x1f\x7f<>:"/\\|?*]/.test(fileName) ||
      fileName.length > 255 || Buffer.byteLength(fileName) > 255 ||
      fileName === "." || fileName === "..")
    fail("FILE_NAME_INVALID", "文件名包含非法字符、路径或结尾");
  const stem = fileName.split(".")[0].trimEnd().toLowerCase();
  if (RESERVED_WINDOWS_NAMES.has(stem) || reservedBase.test(stem))
    fail("FILE_NAME_RESERVED", "文件名为系统保留名称");
  return fileName;
}

function decodeExportPayload(task, maxBytes, transit) {
  if (!task || task.mode !== "binary") fail("UNSUPPORTED_MODE", "仅支持 binary 导出模式");
  const hasPayload = Object.hasOwn(task, "payload");
  const hasData = Object.hasOwn(task, "data");
  if (hasPayload && hasData) fail("PAYLOAD_INVALID", "payload 与 data 不能同时提供");
  const payload = hasPayload ? task.payload : task.data;
  if (!payload || typeof payload !== "string")
    fail("PAYLOAD_REQUIRED", "导出内容不能为空");
  if (payload.length > Math.ceil(maxBytes / 3) * 4)
    fail("FILE_TOO_LARGE", "导出文件超过客户端大小限制");
  if (payload.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload))
    fail("PAYLOAD_INVALID", "导出内容不是规范 base64");
  const buffer = Buffer.from(payload, "base64");
  if (!buffer.length || buffer.toString("base64") !== payload)
    fail("PAYLOAD_INVALID", "导出内容不是规范 base64");
  if (buffer.length > maxBytes)
    fail("FILE_TOO_LARGE", "导出文件超过客户端大小限制");
  if ((transit || Object.hasOwn(task, "size")) &&
      (!Number.isSafeInteger(task.size) || task.size <= 0 || task.size !== buffer.length))
    fail("SIZE_MISMATCH", "导出内容大小校验失败");
  const digest = sha256(buffer);
  if (Object.hasOwn(task, "sha256") && (
      typeof task.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(task.sha256) ||
      task.sha256.toLowerCase() !== digest))
    fail("CHECKSUM_MISMATCH", "导出文件校验失败");
  return { buffer, digest };
}

// Internal-only streaming source. A wire task cannot manufacture a file descriptor.
function validateBinaryExportRequest(task, rawConfig) {
  const config = normalizeExportDirectoryConfig(rawConfig);
  if (!config.enabled || !config.path) fail("FILE_EXPORT_DISABLED", "客户端未启用共享导出目录");
  if (!validId(task?.taskId) || task.mode !== "binary" || Object.hasOwn(task,"payload") || Object.hasOwn(task,"data"))
    fail("PAYLOAD_INVALID", "分块导出任务参数无效");
  const fileName = sanitizeExportFileName(task.fileName);
  const extension = normalizeExtension(path.extname(fileName));
  if (!extension || BLOCKED_EXPORT_EXTENSIONS.has(extension))
    fail("FILE_EXTENSION_BLOCKED", "文件扩展名被禁止");
  if (!config.allowedExtensions.includes(extension)) fail("FILE_EXTENSION_NOT_ALLOWED","文件扩展名未被允许");
  chooseConflictPolicy(task,config.conflictPolicy);
  if (!Number.isSafeInteger(task.size) || task.size<=0 || task.size>config.maxBytes)
    fail("FILE_TOO_LARGE","导出文件大小超限或无效");
  if(typeof task.sha256!=="string"||!/^[a-f0-9]{64}$/i.test(task.sha256))
    fail("CHECKSUM_MISMATCH","导出文件校验失败");
  openExportRoot(config.path);
}
const sha256 = buffer => crypto.createHash("sha256").update(buffer).digest("hex");
const stat = name => {
  try { return fs.lstatSync(name, { bigint: true }); }
  catch (err) { if (err.code === "ENOENT") return null; throw err; }
};
const sameObject = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.ino !== 0n;

function openExportRoot(configuredPath) {
  if (!path.isAbsolute(configuredPath)) fail("PATH_OUTSIDE_ROOT", "授权目录不是绝对路径");
  const root = path.resolve(configuredPath);
  const ancestors = [];
  let item = root;
  for (;;) {
    const st = stat(item);
    if (!st || !st.isDirectory() || st.isSymbolicLink() || !st.ino)
      fail("PATH_OUTSIDE_ROOT", "授权目录及其祖先必须为可验证的真实目录");
    ancestors.push([item, st]);
    const up = path.dirname(item);
    if (up === item) break;
    item = up;
  }
  const canonical = fs.realpathSync.native(root);
  const comparable = p => process.platform === "win32" ? p.toLowerCase() : p;
  if (comparable(path.resolve(canonical)) !== comparable(root))
    fail("PATH_OUTSIDE_ROOT", "授权目录不能通过链接或重解析点");
  function verify() {
    for (const [name, expected] of ancestors) {
      const current = stat(name);
      if (!sameObject(expected, current) || !current.isDirectory() || current.isSymbolicLink())
        fail("PATH_OUTSIDE_ROOT", "授权目录在导出期间发生变化");
    }
  }
  verify();
  const identity = ancestors[0][1];
  return { root, verify, identity: identity.dev.toString() + ':' + identity.ino.toString() };
}

function requireRegularEntry(target) {
  const entry = stat(target);
  if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1n || !entry.ino))
    fail("FILE_NAME_INVALID", "目标不是可安全导出的普通单链接文件");
  return entry;
}

// A simultaneous exporter may have atomically published a candidate while
// its same-directory, random staging entry still exists. It is safe only to
// treat that occupied name as unavailable for RENAME. Never overwrite/unlink it,
// and never accept an external/persistent hardlink merely because nlink is two.
function inspectOccupiedCandidate(target, policy, root) {
  if (policy !== "rename") return requireRegularEntry(target);
  const existing = stat(target);
  if (!existing) return null;
  if (!existing.isFile() || existing.isSymbolicLink() || !existing.ino)
    fail("FILE_NAME_INVALID", "目标不是可安全导出的普通单链接文件");
  if (existing.nlink === 1n) return existing;
  if (existing.nlink !== 2n)
    fail("FILE_NAME_INVALID", "目标不是可安全导出的普通单链接文件");
  root.verify();
  const stagePattern = /^\.hiprint-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.stage$/i;
  const directory = fs.opendirSync(root.root);
  try {
    for (let count = 0; count < 4096; count++) {
      const entry = directory.readSync();
      if (!entry) break;
      if (!stagePattern.test(entry.name)) continue;
      const stagePath = path.join(root.root, entry.name);
      const staged = stat(stagePath);
      if (!sameObject(staged, existing) || !staged.isFile() || staged.isSymbolicLink() || staged.nlink !== 2n) continue;
      root.verify();
      const current = stat(target), currentStage = stat(stagePath);
      if (sameObject(current, existing) && sameObject(currentStage, existing) &&
          current.isFile() && currentStage.isFile() &&
          !current.isSymbolicLink() && !currentStage.isSymbolicLink() &&
          current.nlink === 2n && currentStage.nlink === 2n)
        return current; // occupied; caller skips it for a new candidate
    }
  } finally {
    directory.closeSync();
  }
  // The stage may have already been removed while inspecting it. Only a
  // freshly verified regular single-link file is then considered occupied.
  root.verify();
  return requireRegularEntry(target);
}

function chooseConflictPolicy(task, configured) {
  const override = task.conflictPolicy;
  const value = override === undefined ? configured : override;
  if (!POLICIES.has(value)) fail("INVALID_CONFLICT_POLICY", "无效的重名冲突策略");
  // Both transports honor the configured upper bound on conflict behavior.
  if ((value === "overwrite" && configured !== "overwrite") ||
      (configured === "fail" && value !== "fail"))
    fail("FORBIDDEN", "请求的重名策略未获得设备配置授权");
  return value;
}

function reserveReceipt(connection, scope, taskId, requestId, digest) {
  let map = receiptsByConnection.get(connection);
  if (!map) { map = new Map(); receiptsByConnection.set(connection, map); }
  const taskKey = JSON.stringify([scope, taskId, "task"]);
  const requestKey = requestId == null ? null : JSON.stringify([scope, requestId, "request"]);
  const prior = map.get(taskKey) || (requestKey && map.get(requestKey));
  if (prior) {
    if (prior.digest !== digest || prior.taskId !== taskId || prior.requestId !== requestId)
      fail("REQUEST_CONFLICT", "任务或请求编号已被不同内容使用");
    if (!prior.result) fail("BUSY", "同一导出任务正在处理");
    return { prior };
  }
  const needed = requestKey == null ? 1 : 2;
  if (map.size + needed > MAX_RECEIPTS)
    fail("BUSY", "此连接的导出回执已达安全记录上限；请人工核对后再开始新任务");
  const entry = { digest, taskId, requestId, result: null };
  map.set(taskKey, entry);
  if (requestKey != null) map.set(requestKey, entry);
  return { entry };
}

function commitFile(root, fileName, input, digest, policy, onCommitted) {
  const buffer = input.buffer, source = input.source, byteLength = buffer ? buffer.length : source.byteLength;
  let tempPath = path.join(root.root, ".hiprint-" + crypto.randomUUID() + ".stage");
  let fd, identity, finalPath;
  const cleanTemp = () => {
    if (!tempPath || !identity) return;
    root.verify();
    if (sameObject(stat(tempPath), identity)) fs.unlinkSync(tempPath);
    tempPath = null;
  };
  try {
    root.verify();
    fd = fs.openSync(tempPath, "wx", 0o600);
    identity = fs.fstatSync(fd, { bigint: true });
    root.verify();
    if (!sameObject(stat(tempPath), identity)) fail("PATH_OUTSIDE_ROOT", "临时文件身份发生变化");
    if (buffer) fs.writeFileSync(fd, buffer);
    else {
      const check=crypto.createHash("sha256"), block=Buffer.allocUnsafe(64*1024);
      let position=0;
      const before=fs.fstatSync(source.fd,{bigint:true});
      if(!before.isFile()||before.size!==BigInt(byteLength))
        fail("SIZE_MISMATCH","分块临时文件大小校验失败");
      while(position<byteLength){
        const n=fs.readSync(source.fd,block,0,Math.min(block.length,byteLength-position),position);
        if(n<=0)fail("SIZE_MISMATCH","分块临时文件提前结束");
        check.update(block.subarray(0,n));
        let offset=0;
        while(offset<n){const written=fs.writeSync(fd,block,offset,n-offset);if(written<=0)throw Error("write");offset+=written;}
        position+=n;
      }
      const after=fs.fstatSync(source.fd,{bigint:true});
      if(!sameObject(before,after)||after.size!==before.size||check.digest("hex")!==digest)
        fail("CHECKSUM_MISMATCH","分块临时文件内容校验失败");
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    root.verify();
    if (!sameObject(stat(tempPath), identity)) fail("PATH_OUTSIDE_ROOT", "临时文件身份发生变化");

    const parsed = path.parse(fileName);
    for (let index = 0; index <= 999; index++) {
      const candidate = index ? sanitizeExportFileName(parsed.name + " (" + index + ")" + parsed.ext) : fileName;
      const target = path.join(root.root, candidate);
      root.verify();
      const existing = inspectOccupiedCandidate(target, policy, root);
      if (existing) {
        if (policy === "fail") fail("FILE_EXISTS", "目标文件已存在");
        if (policy === "rename") continue;
        // Existing links are never followed or truncated. Explicit overwrite uses an atomic
        // directory-entry replacement of a verified regular single-link file.
        root.verify();
        if (!sameObject(requireRegularEntry(target), existing))
          fail("PATH_OUTSIDE_ROOT", "目标文件在导出期间发生变化");
        if (!sameObject(stat(tempPath), identity))
          fail("PATH_OUTSIDE_ROOT", "临时文件身份发生变化");
        try { fs.renameSync(tempPath, target); }
        catch (err) {
          // The filesystem can report a failure after a remote share actually committed.
          // If inspection cannot establish the unchanged original, preserve uncertainty.
          try { if (!sameObject(stat(target), existing)) onCommitted(); }
          catch { onCommitted(); }
          throw err;
        }
        onCommitted();
        finalPath = target;
        tempPath = null;
        break;
      }
      try {
        // Atomic no-clobber publication: no check-then-rename overwrite window, even when
        // another process creates the candidate or two independent clients choose the same name.
        if (!sameObject(stat(tempPath), identity)) fail("PATH_OUTSIDE_ROOT", "临时文件身份发生变化");
        fs.linkSync(tempPath, target);
        onCommitted();
        finalPath = target;
        break;
      } catch (err) {
        if (err.code !== "EEXIST") {
          // An ambiguous publication error is not permission for an automatic retry.
          try { if (sameObject(stat(target), identity)) onCommitted(); }
          catch { onCommitted(); }
          throw err;
        }
        // A concurrently created symlink/junction/hardlink is still rejected.
        inspectOccupiedCandidate(target, policy, root);
        if (policy === "fail") fail("FILE_EXISTS", "目标文件已存在");
        if (policy === "overwrite") fail("FILE_EXISTS", "目标文件在导出期间已被创建");
      }
    }
    if (!finalPath) fail("FILE_RENAME_EXHAUSTED", "无法生成不重复文件名");
    cleanTemp();
    root.verify();
    const landed = requireRegularEntry(finalPath);
    if (!sameObject(landed, identity)) fail("RESULT_UNKNOWN", "已发布文件身份无法确认，请人工核对");
    // Independently read the final directory entry rather than echoing a caller-provided digest.
    let verifyFd;
    try {
      verifyFd = fs.openSync(finalPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const before = fs.fstatSync(verifyFd, { bigint: true });
      if (!sameObject(before, identity) || before.size !== BigInt(byteLength))
        fail("RESULT_UNKNOWN", "已发布文件大小或身份无法确认，请人工核对");
      let readBytes=0, readDigest;
      if(buffer){
        const readback=fs.readFileSync(verifyFd);
        readBytes=readback.length;readDigest=sha256(readback);
      }else{
        const check=crypto.createHash("sha256"), block=Buffer.allocUnsafe(64*1024);
        while(readBytes<byteLength){
          const n=fs.readSync(verifyFd,block,0,Math.min(block.length,byteLength-readBytes),readBytes);
          if(n<=0)break;
          check.update(block.subarray(0,n));readBytes+=n;
        }
        readDigest=check.digest("hex");
      }
      const after = fs.fstatSync(verifyFd, { bigint: true });
      root.verify();
      if (!sameObject(requireRegularEntry(finalPath), identity) ||
          !sameObject(after, before) || after.size !== before.size ||
          readBytes !== byteLength || readDigest !== digest)
        fail("RESULT_UNKNOWN", "已发布文件内容无法确认，请人工核对");
      return { fileName: path.basename(finalPath), bytes: readBytes, sha256: readDigest };
    } finally {
      if (verifyFd !== undefined) fs.closeSync(verifyFd);
    }
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    // Never unlink a different file or an entry in a substituted unauthorized root.
    if (tempPath && identity) { try { cleanTemp(); } catch {} }
  }
}

// The synchronous IO boundary owns all export side effects. The transport-specific adapter chooses
// the actual reply event and the authenticated connection-generation identity.
function handleFileExportTask(client, task, rawConfig, context = {}) {
  const event = context.event === "file.export.v1" ? "file.export.v1" : "file.export";
  const v2 = context.v2 === true;
  const transit = context.transit === true;
  const replyId = validId(task?.replyId) ? task.replyId : undefined;
  const providedTaskId = task?.taskId;
  const taskId = validId(providedTaskId) ? providedTaskId : uuidv7();
  const meta = { taskId, replyId };
  let receipt, committed = false, result;
  const connection = context.connection || client;
  try {
    if (!task || typeof task !== "object" || Array.isArray(task))
      fail("PAYLOAD_INVALID", "导出请求必须为对象");
    if ((v2 || Object.hasOwn(task, "taskId")) && !validId(providedTaskId))
      fail("INVALID_TASK_ID", "导出任务编号无效");
    if (v2 && (!validId(task.requestId) || !validId(task.routeId)))
      fail("PAYLOAD_INVALID", "新版导出关联编号无效");
    if (transit && (!replyId || (task.routeId != null && context.negotiated && !v2)))
      fail("PAYLOAD_INVALID", "中转导出回执标识无效");
    const config = normalizeExportDirectoryConfig(rawConfig);
    if (!config.enabled || !config.path)
      fail("FILE_EXPORT_DISABLED", "客户端未启用共享导出目录");
    const fileName = sanitizeExportFileName(task.fileName);
    const extension = normalizeExtension(path.extname(fileName));
    if (!extension || BLOCKED_EXPORT_EXTENSIONS.has(extension))
      fail("FILE_EXTENSION_BLOCKED", "文件扩展名被禁止");
    if (!config.allowedExtensions.includes(extension))
      fail("FILE_EXTENSION_NOT_ALLOWED", "文件扩展名未被允许");
    const policy = chooseConflictPolicy(task, config.conflictPolicy);
    let input, digest, byteLength;
    if(context.binarySource){
      validateBinaryExportRequest(task,config);
      const source=context.binarySource;
      if(!Number.isInteger(source.fd)||source.byteLength!==task.size||
          source.digest!==task.sha256.toLowerCase())
        fail("SIZE_MISMATCH","分块导出来源无效");
      input={source};digest=source.digest;byteLength=source.byteLength;
    }else{
      const decoded=decodeExportPayload(task,config.maxBytes,transit);
      input={buffer:decoded.buffer};digest=decoded.digest;byteLength=decoded.buffer.length;
    }
    const root = openExportRoot(config.path);
    const key = sha256(JSON.stringify([root.root, root.identity, fileName, byteLength, digest, policy]));
    const { prior, entry } = reserveReceipt(connection, transit ? replyId : "", taskId,
      v2 ? task.requestId : null, key);
    if (prior) result = { kind: prior.result.kind, body: { ...prior.result.body, ...meta }};
    else {
      receipt = entry;
      const landed = commitFile(root, fileName, input, digest, policy, () => { committed = true; });
      result = { kind: "success", body: {
        ...meta, fileName: landed.fileName,
        displayPath: getExportCapability(config).displayName + "/" + landed.fileName,
        bytes: landed.bytes, sha256: landed.sha256,
      }};
    }
  } catch (err) {
    // A committed file may exist even when independent verification failed. Never report
    // this outcome as definitely unexecuted; or copy a native error's path/stack to the wire.
    const code = committed ? "RESULT_UNKNOWN" : err.exportError ? err.code : "FILE_EXPORT_FAILED";
    const message = committed ? "文件可能已发布，结果未确认，请人工核对，勿自动重发" :
      err.exportError ? err.message : "文件导出失败";
    result = { kind: "error", body: { ...meta, code, message, ...(v2 && { msg: message }) }};
  }
  if (receipt) receipt.result = { kind: result.kind, body: { ...result.body }};
  // The receipt is fixed before notifying the other endpoint. A broken socket cannot
  // turn a successful local commit into a second error or another file write.
  try { client.emit(event + "." + result.kind, { ...result.body }); } catch {}
  return result;
}

module.exports = {
  normalizeExportDirectoryConfig,
  getExportCapability,
  handleFileExportTask,
  validateBinaryExportRequest,
};
