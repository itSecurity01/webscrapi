const fs = require("fs");
const path = require("path");
const { getMongoConnection, closeMongoConnection } = require("./mongoConnection");

const LOGS_DIR = path.join(process.cwd(), "logs");
let ScraperLog = null; // lazy-required so mongoose is never loaded when MONGODB_URI isn't set
const pending = new Set();

function ensureLogsDir() {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
}

function todayLogPath() {
    const iso = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
    return path.join(LOGS_DIR, `${iso}.json`);
}

function appendToFile(record) {
    ensureLogsDir();
    const filePath = todayLogPath();

    let records = [];
    if (fs.existsSync(filePath)) {
        try {
            records = JSON.parse(fs.readFileSync(filePath, "utf8"));
            if (!Array.isArray(records)) records = [];
        } catch {
            records = [];
        }
    }

    records.push(record);
    fs.writeFileSync(filePath, JSON.stringify(records, null, 2), "utf8");
}

/**
 * Best-effort mirror of `record` into the `scraperLogs` collection (see
 * models/ScraperLog.js). Never throws and never blocks the caller — logs
 * are diagnostic, not critical path, so a scrape/upload run must not fail
 * or slow down just because Mongo is unreachable. Tracked in `pending` so
 * flush() can wait for in-flight writes before the process disconnects/exits.
 */
function persistToMongo(record) {
    if (!process.env.MONGODB_URI) return;

    const write = getMongoConnection()
        .then(conn => {
            if (!conn) return; // already warned once by mongoConnection.js
            if (!ScraperLog) ScraperLog = require("../models/ScraperLog");
            return ScraperLog.create(record);
        })
        .catch(() => {}); // per-write failure (e.g. transient network blip) — local file already has it

    pending.add(write);
    write.finally(() => pending.delete(write));
}

function appendRecord(record) {
    const full = { timestamp: new Date().toISOString(), ...record };
    appendToFile(full);
    persistToMongo(full);
}

function logSuccess({ url, website, product, imageCount, imagesFound, imagesFiltered, durationMs, engine }) {
    appendRecord({
        type: "scrape",
        url,
        website,
        status: "success",
        product,
        images: imageCount,
        imagesFound,
        imagesFiltered,
        durationMs,
        engine,
    });
}

function logFailure({ url, website, error, engine }) {
    appendRecord({
        type: "scrape",
        url,
        website: website || "unknown",
        status: "failed",
        error: error && error.message ? error.message : String(error),
        engine,
    });
}

function logUnknownWebsite(url) {
    appendRecord({ type: "scrape", url, website: "unknown", status: "skipped", error: "No matching website config" });
}

function logUploadSuccess({ site, slug, name, responseId }) {
    appendRecord({ type: "upload", site, slug, product: name, status: "success", responseId: responseId || null });
}

function logUploadFailure({ site, slug, name, error }) {
    appendRecord({
        type: "upload",
        site,
        slug,
        product: name,
        status: "failed",
        error: error && error.message ? error.message : String(error),
    });
}

function writeRunSummary(summary) {
    ensureLogsDir();
    const runsDir = path.join(LOGS_DIR, "runs");
    fs.mkdirSync(runsDir, { recursive: true });
    const filePath = path.join(runsDir, `${summary.runId}.json`);
    fs.writeFileSync(filePath, JSON.stringify(summary, null, 2), "utf8");
    persistToMongo({ type: "runSummary", timestamp: new Date().toISOString(), ...summary });
    return filePath;
}

/** Waits for every Mongo write started so far. Call before the process
 * disconnects/exits so a log fired right before shutdown isn't dropped. */
async function flush() {
    await Promise.allSettled([...pending]);
}

/** flush() + close the shared Mongo connection (if one was ever opened) —
 * lets the process exit naturally instead of hanging on an open socket.
 * Safe to call even when MONGODB_URI was never set. */
async function shutdownMongo() {
    await flush();
    await closeMongoConnection();
}

module.exports = {
    logSuccess,
    logFailure,
    logUnknownWebsite,
    logUploadSuccess,
    logUploadFailure,
    writeRunSummary,
    flush,
    shutdownMongo,
};
