'use strict';

const NOISE = /official|lyric|audio|visuali[sz]er|video|\bhd\b|\bhq\b|\b4k\b|remaster|explicit|clean|\bmv\b|\bm\/v\b|\bfull\b|\bsingle\b|\bdeluxe\b/i;
const FEAT = /^(feat\.?|ft\.?|featuring|with|prod\.?|produced by)\s/i;

function fold(text) {
    return String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function clean(text) {
    return text.replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeTitle(raw) {
    let text = fold(raw);
    text = text.replace(/[([{]([^)\]}]*)[)\]}]/g, (_, inner) => (FEAT.test(inner.trim()) || NOISE.test(inner) ? ' ' : ` ${inner} `));
    text = text.replace(/\s[-\u2013\u2014]\s([^-\u2013\u2014]*)$/, (whole, tail) => (NOISE.test(tail) ? '' : whole));
    text = text.replace(/\s(feat\.?|ft\.?|featuring)\s.*$/, '');
    return clean(text);
}

function normalizeArtist(raw) {
    return clean(fold(raw).replace(/\s-\stopic$/, '').replace(/vevo$/, '').replace(/\bofficial\b/g, ''));
}

function splitArtists(raw) {
    return fold(raw)
        .split(/,|&|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\//)
        .map(normalizeArtist)
        .filter(Boolean);
}

function sameArtist(a, b) {
    const left = normalizeArtist(a);
    const right = normalizeArtist(b);
    if (!left || !right) return false;
    if (left === right || left.includes(right) || right.includes(left)) return true;
    const others = splitArtists(b);
    return splitArtists(a).some((artist) => others.includes(artist));
}

function isExactTrackMatch(source, candidate) {
    const title = normalizeTitle(source.title);
    if (!title || title !== normalizeTitle(candidate.title)) return false;
    return !source.artist || sameArtist(source.artist, candidate.artist);
}

function isExactQueryMatch(query, candidate) {
    const remaining = clean(fold(query)).split(' ').filter(Boolean);
    const titleWords = normalizeTitle(candidate.title).split(' ').filter(Boolean);
    if (!titleWords.length) return false;
    for (const word of titleWords) {
        const index = remaining.indexOf(word);
        if (index === -1) return false;
        remaining.splice(index, 1);
    }
    const artistWords = new Set([...normalizeArtist(candidate.artist).split(' '), 'by']);
    return remaining.every((word) => artistWords.has(word));
}

module.exports = { normalizeTitle, normalizeArtist, isExactTrackMatch, isExactQueryMatch };
