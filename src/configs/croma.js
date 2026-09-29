// Config for croma.com, built + LIVE-VERIFIED (2026-09-29) against the GoPro
// Hero12 PDP (/gopro-hero12-5-3k-and-27mp-240-fps-waterproof-action-camera-
// with-voice-control-black-/p/300424) via an actual headed Playwright run.
//
// BOT PROTECTION, CONFIRMED LIVE: croma.com sits behind Akamai — a plain curl
// fetch and Playwright's default headless Chromium both got an Akamai
// "Access Denied" 403 on this exact URL, while a HEADED Chromium run against
// the identical URL succeeded immediately (HTTP 200). Same situation as
// myntra.js in this repo — run this config with `--headed` (see
// CLI_REFERENCE.md), e.g. `node src/index.js --website=croma --headed`.
//
// THE KEY FINDING: Croma's own Product JSON-LD (one of three ld+json blocks
// on the page, alongside WebSite/BreadcrumbList) ships a genuinely rich
// payload confirmed present in the live render — full 20-image gallery,
// brand.name, sku, INR price, aggregateRating, and a real multi-paragraph
// HTML description — far more than the DOM alone offers. But it ships
// BROKEN: `description` contains literal (unescaped) newline characters
// inside the JSON string, which is invalid per the JSON spec and makes
// `JSON.parse` throw ("Bad control character in string literal"). There is
// also a stray extra `}` after the object's real closing brace. Both defects
// make scraper.js's own `extractJsonLd()` silently give up on this block
// (JSON.parse throws, caught, keeps scanning) and fall straight through to
// the much thinner DOM-only `selectors` below. `beforeExtract` repairs it in
// place instead: escape control characters found INSIDE a string literal
// (a quote/backslash-aware scan, so the JSON's own structural whitespace is
// left untouched), then slice out just the first balanced `{...}` object
// (ignoring the trailing garbage) before re-serializing it back into the
// script tag — same "find script, patch, write back" technique nykaa.js/
// myntra.js/vijaysales.js already use in this repo, just fixing a syntax
// defect here rather than filling in missing fields.
//
// If that repair ever fails (redesign, a differently-broken payload), the
// whole thing is wrapped in try/catch and extraction falls through to the
// DOM `selectors`/`additionalFields` below — those ARE confirmed present in
// the live render (this is not a last-resort guess, unlike myntra.js's DOM
// fallback), just noticeably thinner than the repaired JSON-LD (no full
// gallery order/captions, no clean single-field description).
module.exports = {
    name: "croma",

    beforeExtract: async (page) => {
        await page
            .waitForSelector(["h1.pd-title", "#pdp-product-price"].join(", "), { timeout: 20000, state: "attached" })
            .catch(() => {});

        await page.evaluate(() => {
            try {
                // Escapes raw control characters (newline/CR/tab) that occur
                // INSIDE a JSON string literal, tracked via a quote/backslash-
                // aware single pass. Structural whitespace between tokens
                // (outside any string) is left exactly as-is.
                function repairControlChars(raw) {
                    let out = "";
                    let inString = false;
                    let escaped = false;
                    for (let i = 0; i < raw.length; i++) {
                        const ch = raw[i];
                        if (inString) {
                            if (escaped) { out += ch; escaped = false; continue; }
                            if (ch === "\\") { out += ch; escaped = true; continue; }
                            if (ch === "\"") { inString = false; out += ch; continue; }
                            if (ch === "\n") { out += "\\n"; continue; }
                            if (ch === "\r") { out += "\\r"; continue; }
                            if (ch === "\t") { out += "\\t"; continue; }
                            out += ch;
                        } else {
                            if (ch === "\"") inString = true;
                            out += ch;
                        }
                    }
                    return out;
                }

                // Walks depth/quote-aware from the first "{" to ITS matching
                // close brace, ignoring anything after (Croma's stray trailing
                // "}"). Returns just that balanced substring.
                function extractFirstBalancedObject(str) {
                    const start = str.indexOf("{");
                    if (start === -1) return null;
                    let depth = 0, inStr = false, esc = false;
                    for (let i = start; i < str.length; i++) {
                        const ch = str[i];
                        if (inStr) {
                            if (esc) { esc = false; continue; }
                            if (ch === "\\") { esc = true; continue; }
                            if (ch === "\"") inStr = false;
                            continue;
                        }
                        if (ch === "\"") { inStr = true; continue; }
                        if (ch === "{") depth++;
                        else if (ch === "}") {
                            depth--;
                            if (depth === 0) return str.slice(start, i + 1);
                        }
                    }
                    return null;
                }

                const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
                let productData = null;
                for (const script of scripts) {
                    const repaired = repairControlChars(script.textContent || "");
                    const objStr = extractFirstBalancedObject(repaired);
                    if (!objStr) continue;

                    let data;
                    try {
                        data = JSON.parse(objStr);
                    } catch {
                        continue; // still broken after repair — try the next script block
                    }
                    if (data && data["@type"] === "Product") {
                        script.textContent = JSON.stringify(data);
                        productData = data;
                        break;
                    }
                }

                // aggregateRating has no plain-text DOM equivalent (the visible
                // rating widget is a base64-encoded star image, no numeric
                // value rendered anywhere) — surface it as hidden spans for
                // `additionalFields` to read, same technique as myntra.js.
                const agg = productData && productData.aggregateRating;
                if (agg) {
                    const setField = (name, value) => {
                        if (value === null || value === undefined || value === "") return;
                        const el = document.createElement("span");
                        el.setAttribute("data-scraper-field", name);
                        el.style.display = "none";
                        el.textContent = String(value);
                        document.body.appendChild(el);
                    };
                    setField("ratingValue", agg.ratingValue);
                    setField("ratingCount", agg.ratingCount);
                    setField("reviewCount", agg.reviewCount);
                }
            } catch {
                // Swallow — falls through to the plain (thin/broken) JSON-LD
                // and the DOM `selectors` fallback below.
            }
        });

        // No consent banner observed in the live render; harmless no-op for
        // parity with every other config in this repo.
        const consentSelectors = ["#onetrust-accept-btn-handler", 'button[id*="accept" i]'];
        for (const sel of consentSelectors) {
            const el = page.locator(sel).first();
            if ((await el.count().catch(() => 0)) > 0) {
                await el.click({ timeout: 2000 }).catch(() => {});
                break;
            }
        }
    },

    selectors: {
        // Confirmed: <h1 class="pd-title pd-title-normal">. Only reached if
        // the JSON-LD repair above didn't run (name comes from JSON-LD first).
        title: ["h1.pd-title", "h1"],

        // Confirmed: <span class="amount" id="pdp-product-price" ...>. Only
        // reached if JSON-LD's `offers.price` is unavailable.
        price: ["#pdp-product-price", ".new-price .amount"],

        // No plain-text description block exists in the DOM at all — the
        // only real product description on this page IS the (now-repaired)
        // JSON-LD `description` field. Intentionally no DOM fallback here;
        // expect `description` to come back null if the JSON-LD repair ever
        // fails, not a broken selector.

        // Confirmed: the full 20-image zoom gallery. Falls back to the
        // thumbnail strip if the main gallery is somehow empty.
        images: [".gallery-top img", ".gallery-thumbs img"],

        // No size/color swatches on this product (or on cameras generally —
        // the "Brand Color"/"Lens Specification" radios below are single,
        // pre-selected, disabled config options, not real variant choices) —
        // omitted rather than guessed. See `variantConfigRaw` below.
    },

    additionalFields: {
        // Confirmed: <span id="old-price" ...><span>MRP: </span>₹45,000.00</span>.
        // parse.mrp below strips the "MRP:" label / ₹ symbol / commas.
        mrp: ["#old-price"],

        // Confirmed: "(Save ₹15,010, 33.36% off)".
        discountText: [".dicount-value"],

        // Confirmed: "₹1,412/mo*" EMI teaser next to the price.
        emiValue: ["#pdp-emi-value"],

        // Confirmed: bulleted spec highlights above the fold ("Video
        // Resolution: 5.3K, 240 FPS", "Effective Pixels: 27 MP", ...).
        keyFeatures: { selectors: [".key-features-box .cp-keyfeature li"], multiple: true },

        // Confirmed: the full spec table further down the page (Camera
        // Category / Manufacturer Details / Product Dimensions / ...), each
        // row a `<h4>label</h4>` + details `<li>` pair with no ID/name of its
        // own to hook individually. Raw/positional by necessity — each string
        // is label+value concatenated with no separator (same convention as
        // tatacliq.js's `productDetailsRaw` in this repo) — a reviewer reads
        // it, rather than guessing brittle per-label selectors that would
        // silently misalign on a different product category's spec set.
        specificationsRaw: { selectors: [".cp-specification-spec-info"], multiple: true },

        // Confirmed: the "Brand Color: Black" / "Lens Specification: Built-in
        // Lens" config radios — see selectors.images comment above for why
        // these aren't treated as real size/color variants. Raw/positional
        // for the same reason as specificationsRaw.
        variantConfigRaw: { selectors: [".variant-config-style .variant-info-item"], multiple: true },

        // Confirmed: "Get up to 5% NeuCoins on select products with the Tata
        // Neu HDFC & Tata Neu SBI Bank Credit Card...".
        bankOfferText: [".bank-offer-details-carousel .bank-offers-text-pdp-carousel"],

        // Confirmed: "Standard Delivery Available".
        deliveryText: [".delivery-pincode .delivery-text-nopincode"],

        // Confirmed: "2 Ratings & 2 Reviews" link text next to the star image.
        reviewSummaryText: [".pr-review.review-text"],

        // Patched into hidden spans from JSON-LD's `aggregateRating` above —
        // no plain-text DOM equivalent exists (see beforeExtract comment).
        ratingValue: ['[data-scraper-field="ratingValue"]'],
        ratingCount: ['[data-scraper-field="ratingCount"]'],
        reviewCount: ['[data-scraper-field="reviewCount"]'],
    },

    parse: {
        // Defensive string coercion — `raw` may come from the repaired
        // JSON-LD path (already a plain numeric string there) or a DOM text
        // selector; same convention as every other config in this repo.
        price: (raw) => require("../utils/price").parsePrice(String(raw)),
        mrp: (raw) => require("../utils/price").parsePrice(String(raw)),
    },
};
