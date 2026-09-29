/**
 * Online mirror of logs/*.json (see src/utils/logger.js) — same records the
 * scraper/uploader already write locally, also inserted here whenever
 * MONGODB_URI is set, so a run's activity/errors are queryable/shareable
 * without file access. `strict: false` because the shape varies by `type`
 * (scrape/upload/runSummary) and this is an operational log, not app data —
 * new fields on either side shouldn't require a schema change here.
 */
const mongoose = require("mongoose");

const scraperLogSchema = new mongoose.Schema({
    type: { type: String, required: true }, // "scrape" | "upload" | "runSummary"
    status: String, // "success" | "failed" | "skipped"
}, { timestamps: true, strict: false });

module.exports = mongoose.model("scraperLog", scraperLogSchema, "scraperLogs");
