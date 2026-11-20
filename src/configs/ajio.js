// Config for ajio.com, built from the rendered PDP markup of the Buda Jeans
// Co "Men Regular Fit Flat-Front Cargo Shorts" product
// (https://www.ajio.com/buda-jeans-co-men-regular-fit-flat-front-cargo-shorts/p/703790410_navy),
// captured from a real browser on 2026-11-20. Every DOM selector below is
// confirmed present in that markup.
//
// NOT YET LIVE-VERIFIED with a Playwright run (node_modules wasn't installed
// on the machine this was written on). Check it end-to-end before relying
// on it at scale.
//
// BOT PROTECTION, CONFIRMED: ajio.com is behind Akamai. A plain curl fetch
// of the URL above (real browser User-Agent) got an Akamai "Access Denied"
// 403, which is the same situation as croma.js / myntra.js. Expect headless
// Chromium to be blocked as well and run this config with `--headed`
// (see CLI_REFERENCE.md), e.g. `node src/index.js --website=ajio --headed`.
//
// THE KEY FINDING, CONFIRMED from the page's own <script type=
// "application/ld+json">: Ajio ships `"@type": "ProductGroup"`, not
// "Product". scraper.js's findProductNodes() only matches "Product", so it
// would silently skip the block, and `brand`/`sku` would come back null
// because scraper.js has no DOM fallback for either. The block itself is
// useful: brand.name ("Buda Jeans Co", properly cased, unlike the
// all-caps DOM heading), productGroupID ("703790410_navy"), offers.price,
// category, and `hasVariant[]` with one Product per size (own numeric sku,
// per-size availability, highPrice = MRP). Its `image`, though, is a single
// 78x98 thumbnail. beforeExtract therefore:
//   - retypes the ProductGroup node to "Product", maps productGroupID to
//     sku, and replaces the thumbnail with the full DOM gallery;
//   - fills any other blanks from the DOM. If the block is ever missing,
//     it injects a new Product node built entirely from the DOM.
// Either way scraper.js's normal JSON-LD-first extraction picks it up with
// no changes needed there. This is the same "find script, patch, write
// back" technique that nykaa.js, myntra.js and croma.js use in this repo.
module.exports = {
    name: "ajio",

    beforeExtract: async (page) => {
        // The PDP is client-rendered (React). Wait for the product content
        // column to hydrate.
        await page
            .waitForSelector([".prod-content h1.prod-name", ".prod-content .prod-sp"].join(", "), { timeout: 20000, state: "attached" })
            .catch(() => {});

        // Confirmed: the main carousel (`.image-slick-container`) lazily
        // renders slides. In the captured markup slide 5 of 5 was an EMPTY
        // `.slick-slide` with no <img>. Clicking each thumbnail tab in the
        // left-hand strip forces that slide to render, so the full gallery
        // is in the DOM before extraction.
        const thumbs = page.locator('.product-image-gallery [role="tab"]');
        const thumbCount = await thumbs.count().catch(() => 0);
        for (let i = 0; i < thumbCount; i++) {
            await thumbs.nth(i).click({ timeout: 1500 }).catch(() => {});
            await page.waitForTimeout(150);
        }

        // Confirmed: `#new-read-more-btn` ("More Details") expands the
        // Product Details list with extra rows. Expand it so those rows are
        // included in the description.
        await page.locator("#new-read-more-btn").first().click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(300);

        await page.evaluate(() => {
            try {
                const text = (el) => (el && el.textContent ? el.textContent.replace(/\s+/g, " ").trim() : "");
                const q = (sel) => document.querySelector(sel);
                const qa = (sel) => Array.from(document.querySelectorAll(sel));

                const setField = (name, value) => {
                    if (value === null || value === undefined || value === "") return;
                    const el = document.createElement("span");
                    el.setAttribute("data-scraper-field", name);
                    el.style.display = "none";
                    el.textContent = String(value);
                    document.body.appendChild(el);
                };

                // --- core fields (all confirmed in the captured markup) ---
                const brand = text(q(".prod-content h2.brand-name"));           // "BUDA JEANS CO"
                const name = text(q(".prod-content h1.prod-name"));             // "Men Regular Fit Flat-Front Cargo Shorts"
                const priceText = text(q(".prod-price-section .prod-sp"));      // "₹499"
                const mrpText = text(q(".prod-price-sec .prod-cp"));            // "₹1,849"
                const discountText = text(q(".prod-price-sec .prod-discnt"));   // "(73% off)"
                const selectedColour = text(q("fieldset .prod-color"));         // "navy"

                // SKU: the product code is the last path segment after
                // "/p/", e.g. "703790410_navy" (style id + colour). Ajio
                // gives each colourway its own URL and code.
                const skuMatch = location.pathname.match(/\/p\/([^/?#]+)/);
                const sku = skuMatch ? decodeURIComponent(skuMatch[1]) : "";

                const priceNumber = (s) => {
                    const m = (s || "").replace(/,/g, "").match(/\d+(\.\d+)?/);
                    return m ? m[0] : "";
                };

                // --- images ---
                // Confirmed: the main carousel uses 473x593 renditions
                // ("-473Wx593H-" in the filename) and the thumbnail strip
                // uses 78x98 ("-78Wx98H-"). The two sizes live under
                // DIFFERENT asset-id path segments on the CDN, so a
                // thumbnail URL can't simply be rewritten to the larger size.
                // Use the main carousel and only fall back to thumbnails if
                // it's empty. Skip the static placeholder (/static/img/).
                const imgUrls = (sel) =>
                    [...new Set(qa(sel).map((img) => img.currentSrc || img.src || img.getAttribute("data-src") || "").filter((u) => u && !u.includes("/static/img/")))];
                let images = imgUrls(".image-slick-container .carousel-item img");
                if (images.length === 0) images = imgUrls(".product-image-gallery .img-container img");

                // --- sizes ---
                // Confirmed: each size is `.size-variant-item` with the label
                // in an inner <span> ("S", "M", ...). In-stock ones carry
                // `size-instock`. All labels are captured so a sold-out size
                // still shows in the size range. `availableSizes` holds the
                // in-stock subset.
                const allSizes = [...new Set(qa(".size-variant-block .size-variant-item span").map(text).filter(Boolean))];
                const availableSizes = [...new Set(qa(".size-variant-block .size-variant-item.size-instock span").map(text).filter(Boolean))];

                // --- colours ---
                // Confirmed: each colour swatch is an <a class="swatch-item">
                // holding only an <img>, with the name in `aria-label` and
                // NOT in text. scraper.js's DOM list extraction reads
                // textContent, so the names are surfaced as hidden spans.
                const colourOptions = [...new Set(qa(".color-variant-block .swatch-item").map((a) => (a.getAttribute("aria-label") || "").trim()).filter(Boolean))];
                colourOptions.forEach((c) => setField("colourOption", c));

                // --- product details -> description ---
                // Confirmed: each row is `.pdpTabSub` with a `.tabName` label
                // and a `.detail-list` value (Fabric, Mood, Fit Type, Wash
                // Care, Package Contains, Additional Information 1..n). Joined
                // as "Label: value" lines since the raw container text runs
                // label+value together with no separator.
                const detailRows = qa(".prod-desc .pdpTabSub")
                    .map((row) => {
                        const label = text(row.querySelector(".tabName"));
                        const value = text(row.querySelector(".detail-list"));
                        return { label, value };
                    })
                    .filter((r) => r.value);
                // "More Details" may render extra rows as a plain <li> list
                // (not part of the captured markup, so best-effort). Pick up
                // any non-empty <li> inside the details section that isn't
                // the toggle itself.
                const extraRows = qa(".prod-desc li")
                    .filter((li) => !li.querySelector("#new-read-more-btn") && !li.querySelector(".pdpTabSub"))
                    .map((li) => text(li))
                    .filter(Boolean);
                const description = [
                    ...detailRows.map((r) => (r.label ? `${r.label}: ${r.value}` : r.value)),
                    ...extraRows,
                ].join("\n");
                setField("productDetails", description);

                const detail = (label) => {
                    const row = detailRows.find((r) => r.label.toLowerCase() === label.toLowerCase());
                    return row ? row.value : "";
                };
                setField("fabric", detail("Fabric"));
                setField("fit", detail("Fit Type"));
                setField("mood", detail("Mood"));
                setField("washCare", detail("Wash Care"));
                setField("packageContains", detail("Package Contains"));

                // --- rating ---
                // Confirmed: `.rating-popup` carries aria-label "2.9 star by
                // 349 Ratings". The visible text is split across spans with
                // an <img> in between, so parse the aria-label instead.
                const ratingEl = q(".rating-popup [aria-label]");
                const ratingLabel = ratingEl ? ratingEl.getAttribute("aria-label") : "";
                const ratingMatch = (ratingLabel || "").match(/([\d.]+)\s*star\s*by\s*([\d,]+)/i);
                if (ratingMatch) {
                    setField("ratingValue", ratingMatch[1]);
                    setField("ratingsCount", ratingMatch[2].replace(/,/g, ""));
                }

                setField("mrp", mrpText);
                setField("discountText", discountText.replace(/[()]/g, "").replace(/\s+/g, " ").trim());
                setField("availableSizes", availableSizes.join(", "));
                setField("selectedColour", selectedColour);

                // --- patch or inject the JSON-LD Product node ---
                let productNode = null;
                let productScript = null;
                let productData = null;
                for (const script of qa('script[type="application/ld+json"]')) {
                    let data;
                    try {
                        data = JSON.parse(script.textContent);
                    } catch {
                        continue;
                    }
                    const nodes = Array.isArray(data) ? data : Array.isArray(data && data["@graph"]) ? data["@graph"] : [data];
                    // CONFIRMED: Ajio ships `"@type": "ProductGroup"` (see
                    // module comment), which scraper.js's findProductNodes()
                    // does NOT match. Accept it here, then retype it below.
                    const isProductType = (t) => t === "Product" || t === "ProductGroup";
                    const found = nodes.find((n) => {
                        const t = n && n["@type"];
                        return isProductType(t) || (Array.isArray(t) && t.some(isProductType));
                    });
                    if (found) {
                        productNode = found;
                        productScript = script;
                        productData = data;
                        break;
                    }
                }

                const isNew = !productNode;
                if (isNew) {
                    productNode = { "@context": "https://schema.org", "@type": "Product" };
                    productData = productNode;
                }

                // ProductGroup -> Product so scraper.js picks the node up.
                // `hasVariant` is kept as-is: scraper.js's
                // collectJsonLdVariantValues() already reads sizes from
                // `hasVariant[].size` (S/M/L/XL/XXL on the sample product).
                const groupType = productNode["@type"];
                if (groupType === "ProductGroup" || (Array.isArray(groupType) && groupType.includes("ProductGroup"))) {
                    productNode["@type"] = "Product";
                    // CONFIRMED: `productGroupID` is the style+colour code
                    // ("703790410_navy"), the same code as the URL's /p/ segment.
                    if (!productNode.sku && productNode.productGroupID) productNode.sku = productNode.productGroupID;
                }

                // CONFIRMED: each `hasVariant` entry is a per-size Product
                // with its own numeric `sku` ("703790410011" for S) and
                // `offers.availability` (InStock / OutOfStock). Use these
                // instead of the DOM for size stock status. On the sample
                // product, JSON-LD marked XL OutOfStock while the DOM size
                // button for XL still had the `size-instock` class.
                const variants = Array.isArray(productNode.hasVariant) ? productNode.hasVariant : [];
                if (variants.length > 0) {
                    const inStock = variants
                        .filter((v) => v && v.size && /InStock|LimitedAvailability/i.test(String((v.offers && v.offers.availability) || "")))
                        .map((v) => v.size);
                    // Overrides the DOM-derived span set earlier (extractText
                    // takes the FIRST match, so remove that one first).
                    qa('[data-scraper-field="availableSizes"]').forEach((el) => el.remove());
                    setField("availableSizes", inStock.join(", "));
                    setField("variantSkus", variants.filter((v) => v && v.size && v.sku).map((v) => `${v.size}: ${v.sku}`).join(", "));
                    // CONFIRMED: `highPrice` (1849) on each variant offer is the MRP.
                    const high = variants.map((v) => v && v.offers && v.offers.highPrice).find((h) => h != null);
                    if (high != null) setField("mrpJsonLd", `₹${high}`);
                }
                // CONFIRMED: "Men > Western Wear > Shorts & 3/4ths".
                setField("category", productNode.category);

                // Fill in blanks only. A native value takes precedence,
                // except for images (below).
                if (!productNode.name && name) productNode.name = name;
                const nativeBrand = productNode.brand && (typeof productNode.brand === "string" ? productNode.brand : productNode.brand.name);
                if (!nativeBrand && brand) productNode.brand = { "@type": "Brand", name: brand };
                if (!productNode.sku && !productNode.mpn && sku) productNode.sku = sku;
                if (!productNode.description && description) productNode.description = description;

                // Use the DOM gallery when it has more images than the
                // native node, since product JSON-LD usually lists only a
                // single cover image.
                // CONFIRMED: Ajio's native `image` is ONE 78x98 thumbnail
                // ("-78Wx98H-"), which is useless as a product photo. Prefer
                // the DOM gallery. If that's empty, use the 473x593 image
                // from the first variant instead.
                const nativeImages = productNode.image ? (Array.isArray(productNode.image) ? productNode.image : [productNode.image]) : [];
                const variantImage = variants.map((v) => v && v.image).find(Boolean);
                if (images.length > 0 && images.length >= nativeImages.length) productNode.image = images;
                else if (variantImage && nativeImages.every((u) => /-78Wx98H-/.test(String(u)))) productNode.image = [variantImage];

                if (!productNode.size && allSizes.length > 0) productNode.size = allSizes;
                if (!productNode.color && selectedColour) productNode.color = selectedColour;

                const offers = Array.isArray(productNode.offers) ? productNode.offers[0] : productNode.offers;
                if (!offers || offers.price == null) {
                    const p = priceNumber(priceText);
                    if (p) productNode.offers = { "@type": "Offer", price: p, priceCurrency: "INR" };
                }

                // --- discount % ---
                // Uses the page's own "(73% off)" badge when it rendered.
                // Otherwise it's calculated from selling price and MRP:
                //   selling price: DOM `.prod-sp`, else JSON-LD offers.price
                //   MRP: DOM `.prod-cp`, else JSON-LD hasVariant[].offers.highPrice
                // Sample product: (1849 - 499) / 1849 = 73%, matching the badge.
                const badgePct = (discountText.match(/(\d+(?:\.\d+)?)\s*%/) || [])[1];
                let discountPct = badgePct ? Math.round(parseFloat(badgePct)) : null;
                if (discountPct == null) {
                    const finalOffers = Array.isArray(productNode.offers) ? productNode.offers[0] : productNode.offers;
                    const sp = parseFloat(priceNumber(priceText) || (finalOffers && finalOffers.price != null ? String(finalOffers.price) : ""));
                    const variantHigh = variants.map((v) => v && v.offers && v.offers.highPrice).find((h) => h != null);
                    const mrp = parseFloat(priceNumber(mrpText) || (variantHigh != null ? String(variantHigh) : ""));
                    if (sp > 0 && mrp > sp) discountPct = Math.round(((mrp - sp) / mrp) * 100);
                }
                if (discountPct != null) {
                    setField("discountPercent", `${discountPct}%`);
                    if (!discountText) setField("discountText", `${discountPct}% off`);
                }

                if (isNew) {
                    const script = document.createElement("script");
                    script.type = "application/ld+json";
                    script.textContent = JSON.stringify(productData);
                    document.head.appendChild(script);
                } else {
                    productScript.textContent = JSON.stringify(productData);
                }
            } catch {
                // Swallow the error. Extraction falls through to the DOM
                // `selectors` below.
            }
        });
    },

    selectors: {
        // All confirmed in the captured PDP markup. Only reached if the
        // JSON-LD patch above didn't run.
        title: [".prod-content h1.prod-name", "h1.prod-name"],
        price: [".prod-price-section .prod-sp", ".prod-sp"],
        description: ['[data-scraper-field="productDetails"]', ".prod-desc .prod-list"],
        images: [".image-slick-container .carousel-item img", ".product-image-gallery .img-container img"],
        sizes: [".size-variant-block .size-variant-item span"],
        // Swatch names live in aria-label, not text (see beforeExtract), so
        // read the hidden spans first and fall back to the selected colour.
        colors: ['[data-scraper-field="colourOption"]', "fieldset .prod-color"],
    },

    additionalFields: {
        mrp: ['[data-scraper-field="mrp"]', '[data-scraper-field="mrpJsonLd"]', ".prod-price-sec .prod-cp"],
        category: ['[data-scraper-field="category"]'],
        // "S: 703790410011, M: 703790410012, ..." from JSON-LD hasVariant.
        variantSkus: ['[data-scraper-field="variantSkus"]'],
        // e.g. "73%". From the page badge, or calculated from price and MRP
        // when the badge is missing (see beforeExtract).
        discountPercent: ['[data-scraper-field="discountPercent"]'],
        discountText: ['[data-scraper-field="discountText"]', ".prod-price-sec .prod-discnt"],
        selectedColour: ['[data-scraper-field="selectedColour"]', "fieldset .prod-color"],
        colourOptions: { selectors: ['[data-scraper-field="colourOption"]'], multiple: true },
        availableSizes: ['[data-scraper-field="availableSizes"]'],
        ratingValue: ['[data-scraper-field="ratingValue"]'],
        ratingsCount: ['[data-scraper-field="ratingsCount"]'],
        fabric: ['[data-scraper-field="fabric"]'],
        fit: ['[data-scraper-field="fit"]'],
        mood: ['[data-scraper-field="mood"]'],
        washCare: ['[data-scraper-field="washCare"]'],
        packageContains: ['[data-scraper-field="packageContains"]'],

        // Confirmed: e.g. "Use Code NEW30" plus "Get it for ₹370". This is
        // the first promo block only; "+3 More" hides the rest.
        promoCode: [".pdp-promotion .promo-title"],
        promoPrice: [".pdp-promotion .promo-discounted-price"],

        // Confirmed: "10 day Return and Exchange".
        returnPolicy: [".return-desc > span:first-child"],

        // Confirmed: breadcrumb trail Home / Men / Western Wear /
        // Shorts & 3/4ths / <product>.
        breadcrumbs: { selectors: [".breadcrumb-sec .breadcrumb-list a"], multiple: true },
    },

    parse: {
        // Defensive string coercion. `raw` may come from the JSON-LD path
        // (a plain numeric string) or DOM text ("₹499"). Same convention as
        // every other config in this repo.
        price: (raw) => require("../utils/price").parsePrice(String(raw)),
        mrp: (raw) => require("../utils/price").parsePrice(String(raw)),
    },
};
