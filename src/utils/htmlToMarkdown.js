/**
 * Converts the small subset of HTML that actually shows up in scraped
 * product descriptions (p/br/strong/b/em/i/ul/ol/li/h1-h6/a, occasionally
 * div/span wrappers — see src/configs/*.js for confirmed examples, e.g.
 * croma.js's JSON-LD description) into Markdown. Not a general HTML parser —
 * there's no real DOM here, just a sequence of regex passes — but these
 * descriptions are simple, flat content fragments (no attributes worth
 * preserving besides <a href>), so a full parser would be overkill.
 *
 * Safe to call on a plain-text (non-HTML) description too: with no tags to
 * match, every pass is a no-op and the text comes back unchanged (just
 * whitespace-trimmed).
 */

const NAMED_ENTITIES = {
    nbsp: " ",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    rsquo: "’",
    lsquo: "‘",
    rdquo: "”",
    ldquo: "“",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    trade: "™",
    reg: "®",
    copy: "©",
    deg: "°",
};

function decodeEntities(str) {
    return str
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&(\w+);/g, (match, name) => {
            const lower = name.toLowerCase();
            return lower === "amp" ? "&" : NAMED_ENTITIES[lower] !== undefined ? NAMED_ENTITIES[lower] : match;
        })
        // Re-decode &amp; last so an entity like "&amp;nbsp;" (double-encoded
        // source HTML, seen on a couple of sites) doesn't leave a literal
        // "&nbsp;" behind after only one pass.
        .replace(/&amp;/g, "&");
}

/** Escapes markdown-significant characters inside inline text so scraped
 * copy (which may itself contain a literal "*" or "_") doesn't accidentally
 * turn into unintended emphasis once this text sits in a .md file. */
function escapeMarkdown(text) {
    return text.replace(/([*_`[\]])/g, "\\$1");
}

function stripTags(html) {
    return html.replace(/<[^>]+>/g, "");
}

function htmlToMarkdown(html) {
    if (html == null) return "";
    let text = String(html);
    if (!text.trim()) return "";

    // Nothing tag-shaped at all — treat as already-plain text, just
    // normalize entities/whitespace below instead of running the (harmless
    // but pointless) tag passes.
    const hasTags = /<[a-z][\s\S]*>/i.test(text);

    if (hasTags) {
        // Drop non-content elements outright, comments included.
        text = text.replace(/<!--[\s\S]*?-->/g, "");
        text = text.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "");

        // Innermost-first ordering matters here since these are sequential
        // regex passes, not a real tree walk: links/strong/em must run
        // BEFORE headings/lists/paragraphs, otherwise e.g. a heading
        // containing <a href> would have its link's own tag (and href)
        // stripped as "just an inner tag" before the link pass ever sees it.
        text = text.replace(/<br\s*\/?>/gi, "\n");
        text = text.replace(/<a\s+[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
            const label = escapeMarkdown(stripTags(inner)).trim();
            return label ? `[${label}](${href})` : href;
        });
        text = text.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => {
            const clean = escapeMarkdown(stripTags(inner)).trim();
            return clean ? `**${clean}**` : "";
        });
        text = text.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => {
            const clean = escapeMarkdown(stripTags(inner)).trim();
            return clean ? `*${clean}*` : "";
        });

        // Headings — after inline passes above so a heading wrapping a link/
        // bold span keeps that markdown instead of losing it to stripTags().
        text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
            const hashes = "#".repeat(Number(level));
            return `\n\n${hashes} ${stripTags(inner).trim()}\n\n`;
        });

        // Lists — one pass per <ul>/<ol> block so numbering restarts per list
        // and bullet vs. number is decided by the wrapper, not guessed
        // per-<li>. No escapeMarkdown() here: by this point an <li>'s inner
        // text may already contain markdown syntax injected by the
        // link/strong/em passes above (e.g. "**Bold**"), and escaping now
        // would corrupt that already-generated syntax rather than protect it.
        text = text.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner) => {
            const items = [...inner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)]
                .map((m) => stripTags(m[1]).replace(/\s+/g, " ").trim())
                .filter(Boolean);
            return items.length ? `\n\n${items.map((item) => `- ${item}`).join("\n")}\n\n` : "";
        });
        text = text.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => {
            const items = [...inner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)]
                .map((m) => stripTags(m[1]).replace(/\s+/g, " ").trim())
                .filter(Boolean);
            return items.length ? `\n\n${items.map((item, i) => `${i + 1}. ${item}`).join("\n")}\n\n` : "";
        });
        // A stray <li> outside any <ul>/<ol> (malformed source markup) — treat
        // as a bullet rather than dropping it silently.
        text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
            const clean = stripTags(inner).replace(/\s+/g, " ").trim();
            return clean ? `\n- ${clean}\n` : "";
        });

        text = text.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) =>
            `\n\n> ${stripTags(inner).trim().replace(/\n+/g, "\n> ")}\n\n`
        );

        // Block wrappers — unwrap, just add paragraph spacing. <div> is
        // common as a plain layout wrapper on scraped pages, not a real
        // paragraph break, so it gets a single newline rather than a blank
        // line like <p>.
        text = text.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => `\n\n${stripTags(inner).trim()}\n\n`);
        text = text.replace(/<div[^>]*>([\s\S]*?)<\/div>/gi, (_, inner) => `\n${stripTags(inner).trim()}\n`);

        // Anything left (span, font, sup, other wrapper tags with no
        // markdown equivalent) — drop the tag, keep its text content.
        text = stripTags(text);
    }

    text = decodeEntities(text);

    // Collapse: trailing whitespace per line, 3+ blank lines -> 1 blank
    // line, leading/trailing blank lines trimmed.
    text = text
        .split("\n")
        .map((line) => line.replace(/[ \t]+$/g, ""))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

    return text;
}

module.exports = { htmlToMarkdown };
