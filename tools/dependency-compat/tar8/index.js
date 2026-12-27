"use strict";

// Compatibility only. The genuine maintained node-tar parses, validates and extracts;
// this module neither implements an archive parser nor weakens its safety policy.
// Consumers: sqlite3@6.0.1 (local synchronous extraction), node-gyp@12.x (file or
// checksum-pipeline extraction), and electron-builder's artifact/cache extraction.
// Remove after all upstream consumers adopt the maintained tar API.
const tar = require("tar8");
const path = require("node:path");
const fs = require("node:fs");
const { PassThrough, Writable } = require("node:stream");
const { finished } = require("node:stream/promises");

const allowed = new Set(["file", "cwd", "sync", "strip", "filter", "onwarn"]);
function regularArchiveFile(file) {
  if (typeof file !== "string" || !file || file.includes("\0")) throw new TypeError("Invalid archive file");
  const actual = fs.realpathSync(path.resolve(file));
  if (!fs.statSync(actual).isFile()) throw new TypeError("Archive must be a regular file");
  return actual;
}

function validateOptions(options) {
  if (!options || typeof options !== "object" || Array.isArray(options) ||
      (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)) {
    throw new TypeError("Invalid legacy extraction options");
  }
  for (const key of Reflect.ownKeys(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!allowed.has(key) || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("Unsupported legacy extraction option: " + String(key));
    }
  }
  if (typeof options.cwd !== "string" || !path.isAbsolute(options.cwd) || options.cwd.includes("\0")) {
    throw new TypeError("Extraction directory must be absolute");
  }
  const cwd = fs.realpathSync(options.cwd);
  if (!fs.statSync(cwd).isDirectory() || cwd === path.parse(cwd).root) throw new TypeError("Invalid extraction directory");
  const validated = { cwd, strict: true, preservePaths: false };
  if (options.file !== undefined) validated.file = regularArchiveFile(options.file);
  if (options.strip !== undefined) {
    if (options.strip !== 0 && options.strip !== 1) throw new TypeError("Unsupported strip count");
    validated.strip = options.strip;
  }
  for (const fn of ["filter", "onwarn"]) if (options[fn] !== undefined) {
    if (typeof options[fn] !== "function") throw new TypeError("Invalid " + fn);
    validated[fn] = options[fn];
  }
  if (options.sync !== undefined && typeof options.sync !== "boolean") throw new TypeError("Invalid synchronous extraction flag");
  if (options.sync && !validated.file) throw new TypeError("Synchronous extraction requires a local archive");
  return validated;
}

function streamingExtract(options) {
  const input = new PassThrough();
  let completion;
  const sink = new Writable({
    write(chunk, encoding, done) { input.write(chunk, encoding, done); },
    final(done) { input.end(); completion.then(() => done(), done); },
    destroy(error, done) {
      if (!input.destroyed) input.destroy(error || undefined);
      done(error);
    },
  });
  input.on("error", error => { if (!sink.destroyed) sink.destroy(error); });
  completion = (async () => {
    // Same drain semantics used by upstream node-gyp's tar8 migration:
    // never stop the incoming SHA pipeline at the archive end marker.
    await tar.extract({ ...options, input: input.iterator({ destroyOnReturn: false }) });
    await finished(input.resume());
  })();
  completion.catch(error => { if (!sink.destroyed) sink.destroy(error); });
  return sink;
}

function extract(options, ...extra) {
  if (extra.length) throw new TypeError("Unsupported legacy extraction arguments");
  const validated = validateOptions(options);
  if (options.sync) return tar.extractSync(validated);
  if (validated.file) return tar.extract(validated);
  return streamingExtract(validated);
}

// electron-builder's tar archive creation already uses the maintained API with
// explicit output and cwd. It needs no compatibility translation.
module.exports = { extract, x: extract, create: tar.create, c: tar.create };
