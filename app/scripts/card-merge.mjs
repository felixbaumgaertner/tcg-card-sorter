// Adds hand-typed printings to the card list. Pure (no files), so it can be tested.
// The command around it is scripts/merge-cards.mjs.
//
// One line of the CSV file is one printing. Columns (the first line names them, any order):
//   code       as printed on the card: "LGC 012/240", "LGC 012a/240", "LGC R01", "LGC 241*/240"
//   name       the card's name
//   type       Unit, Gear, Spell, Rune, Legend, Battlefield, Card
//   rarity     Common, Uncommon, Rare, Epic, Showcase, Promo
//   domains    none, one, or two with "/" between: "Fury/Calm"; also "Colorless"
//   supertype  (may be empty) Champion, Basic, Signature, Token
//   variant    (may be empty: worked out from the code) normal, alt, overnumbered, signature,
//              rune, special, token, promo
//   set_name, published   only needed on the first line of a set the list does not know yet;
//              published as YYYY-MM-DD

const TYPES = ['Unit', 'Gear', 'Spell', 'Rune', 'Legend', 'Battlefield', 'Card'];
const RARITIES = ['Common', 'Uncommon', 'Rare', 'Epic', 'Showcase', 'Promo'];
const DOMAINS = ['Fury', 'Calm', 'Mind', 'Body', 'Chaos', 'Order', 'Colorless'];
const SUPERTYPES = ['Champion', 'Basic', 'Signature', 'Token'];
const VARIANTS = ['normal', 'alt', 'overnumbered', 'signature', 'rune', 'special', 'token', 'promo'];
const NEEDED = ['code', 'name', 'type', 'rarity'];

/** Splits CSV text into rows of cells. Handles quotes, commas or semicolons, and Windows line ends. */
export function parseCsv(text) {
	const clean = text.replace(/^\uFEFF/, '');
	const firstLine = clean.split(/\r?\n/, 1)[0];
	const comma = (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ';' : ',';
	const rows = [];
	let row = [];
	let cell = '';
	let quoted = false;
	for (let i = 0; i < clean.length; i++) {
		const c = clean[i];
		if (quoted) {
			if (c === '"' && clean[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (c === '"') quoted = false;
			else cell += c;
		} else if (c === '"') quoted = true;
		else if (c === comma) {
			row.push(cell);
			cell = '';
		} else if (c === '\n' || c === '\r') {
			if (c === '\r' && clean[i + 1] === '\n') i++;
			row.push(cell);
			cell = '';
			rows.push(row);
			row = [];
		} else cell += c;
	}
	if (cell !== '' || row.length) {
		row.push(cell);
		rows.push(row);
	}
	return rows.map((r) => r.map((v) => v.trim())).filter((r) => r.some((v) => v !== '') && !r[0].startsWith('#'));
}

/**
 * "LGC 012a/240" -> { set: "LGC", number: "012a", total: "240" }. Null if it is no card code.
 * The same shapes the reader accepts: three digits (with a letter for alternate art or a star
 * for a signature), or R / SP / T and digits for runes, specials and tokens.
 */
export function splitCode(code) {
	const m = code.trim().match(/^([A-Z]{2,3})[ -]((?:\d{3}[a-z*]?)|(?:(?:R|SP|T)\d{1,3}[a-z]?))(?:[/-](\d{3}))?$/);
	return m ? { set: m[1], number: m[2], total: m[3] ?? null } : null;
}

/** The kind of printing, from the number alone and whether it lies above the set size. */
export function variantFromCode(number, total) {
	if (/^R\d/.test(number)) return 'rune';
	if (/^SP\d/.test(number)) return 'special';
	if (/^T\d/.test(number)) return 'token';
	if (number.endsWith('*')) return 'signature';
	if (/[a-z]$/.test(number)) return 'alt';
	if (total && Number(number) > Number(total)) return 'overnumbered';
	return 'normal';
}

const shortId = (id) => id.replace(/^([a-z]+-[0-9a-z*]+)-\d{3}$/, '$1');

/**
 * @param {{ source: string[], sets: {id: string, name: string, published: string}[], cards: object[] }} list
 * @param {string} csv
 * @param {{ replace?: boolean }} options  replace: a line whose card is already in the list overwrites it
 * @returns {{ list: object, added: string[], replaced: string[], newSets: string[], errors: string[], warnings: string[] }}
 *   `list` is the merged list; it must only be written if `errors` is empty.
 */
export function mergeCards(list, csv, options = {}) {
	const errors = [];
	const warnings = [];
	const added = [];
	const replaced = [];
	const newSets = [];
	const rows = parseCsv(csv);
	if (!rows.length) return { list, added, replaced, newSets, errors: ['the file is empty'], warnings };
	const head = rows[0].map((h) => h.toLowerCase());
	for (const need of NEEDED) if (!head.includes(need)) errors.push(`column "${need}" is missing in the first line`);
	if (errors.length) return { list, added, replaced, newSets, errors, warnings };

	const sets = list.sets.map((s) => ({ ...s }));
	const cards = [...list.cards];
	const byId = new Map(cards.map((c, i) => [c.id, i]));
	const byShort = new Map(cards.map((c) => [shortId(c.id), c.id]));
	const seenHere = new Map();

	rows.slice(1).forEach((cells, n) => {
		const line = n + 2;
		const get = (name) => cells[head.indexOf(name)] ?? '';
		const bad = (text) => errors.push(`line ${line}: ${text}`);
		const code = get('code');
		const split = splitCode(code);
		if (!split) return bad(`"${code}" is no card code (wanted like "LGC 012/240", "LGC 012a/240", "LGC R01")`);
		const { set, number, total } = split;
		if (/^\d/.test(number) && !total) return bad(`"${code}": a plain number needs the set size after a slash, as printed ("${set} ${number}/240")`);
		const id = [set, number, total].filter(Boolean).join('-').toLowerCase();

		if (!sets.some((s) => s.id === set)) {
			const name = get('set_name');
			const published = get('published');
			if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(published) || Number.isNaN(Date.parse(published))) {
				return bad(`set ${set} is new: its first line needs set_name and published (YYYY-MM-DD)`);
			}
			sets.push({ id: set, name, published });
			newSets.push(set);
		}

		const name = get('name');
		if (!name) return bad(`"${code}" has no name`);
		const type = get('type');
		if (!TYPES.includes(type)) return bad(`"${code}": type "${type}" is not one of ${TYPES.join(', ')}`);
		const rarity = get('rarity');
		if (!RARITIES.includes(rarity)) return bad(`"${code}": rarity "${rarity}" is not one of ${RARITIES.join(', ')}`);
		const supertype = get('supertype') || null;
		if (supertype && !SUPERTYPES.includes(supertype)) return bad(`"${code}": supertype "${supertype}" is not one of ${SUPERTYPES.join(', ')}`);
		const domains = get('domains') ? get('domains').split('/').map((d) => d.trim()).filter(Boolean) : [];
		const strange = domains.filter((d) => !DOMAINS.includes(d));
		if (strange.length) return bad(`"${code}": domain "${strange[0]}" is not one of ${DOMAINS.join(', ')}`);
		if (domains.length > 2 || new Set(domains).size !== domains.length) return bad(`"${code}": at most two different domains`);
		const variant = get('variant') || variantFromCode(number, total);
		if (!VARIANTS.includes(variant)) return bad(`"${code}": variant "${variant}" is not one of ${VARIANTS.join(', ')}`);
		const guess = variantFromCode(number, total);
		if (get('variant') && guess !== 'normal' && guess !== 'overnumbered' && variant !== guess && variant !== 'promo') warnings.push(`line ${line}: "${code}" looks like "${guess}" but the file says "${variant}"`);

		if (seenHere.has(shortId(id))) return bad(`"${code}" is in the file twice (also line ${seenHere.get(shortId(id))})`);
		seenHere.set(shortId(id), line);

		const card = { id, set, num: Number(number.match(/\d+/)[0]), variant, name, type, supertype, rarity, domains, landscape: type === 'Battlefield' };
		const there = byId.has(id) ? id : byShort.get(shortId(id));
		if (there !== undefined) {
			const old = cards[byId.get(there)];
			if (!options.replace) {
				return bad(`"${code}" is already in the list as ${there} ("${old.name}"); use --replace to overwrite it`);
			}
			if (there !== id) warnings.push(`line ${line}: ${there} becomes ${id}`);
			cards[byId.get(there)] = card;
			replaced.push(id);
			return;
		}
		if (cards.some((c) => c.set === set && c.num === card.num && c.variant === variant && c.name !== name && variant === 'normal')) {
			warnings.push(`line ${line}: another normal card of ${set} already has number ${card.num}`);
		}
		byId.set(id, cards.length);
		byShort.set(shortId(id), id);
		cards.push(card);
		added.push(id);
	});

	sets.sort((a, b) => a.published.localeCompare(b.published));
	cards.sort((a, b) => a.set.localeCompare(b.set) || a.num - b.num || a.id.localeCompare(b.id));
	return { list: { ...list, sets, cards }, added, replaced, newSets, errors, warnings };
}

/** Cards per set, for the summary. */
export function countBySet(list) {
	return list.sets.map((s) => ({ ...s, cards: list.cards.filter((c) => c.set === s.id).length }));
}
