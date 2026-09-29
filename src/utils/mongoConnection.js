const mongoose = require("mongoose");

let connectPromise = null;
let warned = false;

/**
 * Lazily connects (once per process) to MONGODB_URI, reusing mongoose's
 * default connection so this never fights with a script (e.g.
 * uploadToMongo.js) that already connected it directly. Returns `null`
 * instead of throwing when MONGODB_URI isn't set or the connection attempt
 * fails — callers (logger.js) treat that as "no Mongo available right now"
 * and just skip, rather than crashing a scrape/upload run over it.
 */
function getMongoConnection() {
    if (!process.env.MONGODB_URI) return Promise.resolve(null);
    if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose.connection);

    if (!connectPromise) {
        connectPromise = mongoose.connect(process.env.MONGODB_URI)
            .then(() => mongoose.connection)
            .catch(error => {
                connectPromise = null;
                if (!warned) {
                    warned = true;
                    console.warn(`[mongo] Could not connect (${error.message}) — continuing without it.`);
                }
                return null;
            });
    }
    return connectPromise;
}

/** Closes the shared connection, if one was ever opened. Safe no-op otherwise. */
async function closeMongoConnection() {
    if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
    }
}

module.exports = { getMongoConnection, closeMongoConnection };
