// The paper template for setting up the dock: a sheet the size of the platform with four round
// marks. It is laid on the platform, against the end stop; the page finds the marks in the camera
// picture and from then on knows where every millimetre of the platform is.
//
// One description, used three ways: as SVG and PDF for printing (scripts/make-template.mjs) and
// by the tests, which paint it into made-up camera pictures.
// No imports here, so plain Node can load this file.

export const SHEET = { width: 66, length: 92 };

/**
 * Middles of the marks in platform millimetres, clockwise as seen from above, starting with the
 * big one. The big one sits near the end stop, on the left when the end stop is at the bottom.
 */
export const MARKS = [
	{ x: 9.5, y: 82.5, d: 8 },
	{ x: 7, y: 7, d: 5 },
	{ x: 59, y: 7, d: 5 },
	{ x: 59, y: 85, d: 5 }
];

/** Dark blue: dark enough to be found, and not a black blob on the printout. */
export const INK = [26, 42, 74];

export type Shape =
	| { kind: 'circle'; x: number; y: number; r: number }
	| { kind: 'rect'; x: number; y: number; w: number; h: number; dash?: boolean; width?: number }
	| { kind: 'line'; x1: number; y1: number; x2: number; y2: number; width?: number }
	| { kind: 'text'; x: number; y: number; size: number; text: string; turn?: number };

/** What is printed, in millimetres from the sheet's top left corner. `guides`: the thin lines and words. */
export function templateShapes(guides = true): Shape[] {
	const shapes: Shape[] = MARKS.map((m) => ({ kind: 'circle', x: m.x, y: m.y, r: m.d / 2 }));
	if (!guides) return shapes;
	shapes.push(
		// Cut along this line.
		{ kind: 'rect', x: 0, y: 0, w: SHEET.width, h: SHEET.length, width: 0.2 },
		// Where a card lies: centred, against the end stop.
		{ kind: 'rect', x: 1.5, y: 4, w: 63, h: 88, dash: true, width: 0.15 },
		{ kind: 'text', x: 36, y: 80, size: 3, text: 'END STOP THIS SIDE' },
		{ kind: 'line', x1: 36, y1: 82, x2: 36, y2: 88, width: 0.3 },
		{ kind: 'line', x1: 34.5, y1: 86.2, x2: 36, y2: 88, width: 0.3 },
		{ kind: 'line', x1: 37.5, y1: 86.2, x2: 36, y2: 88, width: 0.3 },
		{ kind: 'text', x: 33, y: 44, size: 2.6, text: 'Dock template 66 x 92 mm' },
		{ kind: 'text', x: 33, y: 49, size: 2.2, text: 'Print at 100 %, cut on the outer line.' },
		{ kind: 'text', x: 33, y: 53, size: 2.2, text: 'Dashed: where a card lies.' },
		// To check the print size with a ruler.
		{ kind: 'line', x1: 13, y1: 62, x2: 53, y2: 62, width: 0.3 },
		{ kind: 'line', x1: 13, y1: 60.5, x2: 13, y2: 63.5, width: 0.3 },
		{ kind: 'line', x1: 53, y1: 60.5, x2: 53, y2: 63.5, width: 0.3 },
		{ kind: 'text', x: 33, y: 66, size: 2.2, text: 'This line is 40 mm long.' }
	);
	return shapes;
}

const PAGE = { width: 210, height: 297 }; // A4
const OFFSET = { x: (PAGE.width - SHEET.width) / 2, y: 40 };
const ink = `rgb(${INK.join(',')})`;

/** The template on an A4 page, true size. */
export function templateSvg(): string {
	const parts = templateShapes().map((s) => {
		if (s.kind === 'circle') return `<circle cx="${s.x}" cy="${s.y}" r="${s.r}" fill="${ink}"/>`;
		if (s.kind === 'rect')
			return `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="none" stroke="${ink}" stroke-width="${s.width ?? 0.2}"${s.dash ? ' stroke-dasharray="1.5 1"' : ''}/>`;
		if (s.kind === 'line') return `<line x1="${s.x1}" y1="${s.y1}" x2="${s.x2}" y2="${s.y2}" stroke="${ink}" stroke-width="${s.width ?? 0.2}"/>`;
		return `<text x="${s.x}" y="${s.y}" font-size="${s.size}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" fill="${ink}">${s.text}</text>`;
	});
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE.width}mm" height="${PAGE.height}mm" viewBox="0 0 ${PAGE.width} ${PAGE.height}"><rect width="${PAGE.width}" height="${PAGE.height}" fill="white"/><g transform="translate(${OFFSET.x} ${OFFSET.y})">${parts.join('')}</g></svg>`;
}

/** The same page as a PDF file (text). Drawn as lines and curves, so it prints sharp at any size. */
export function templatePdf(): string {
	const pt = 72 / 25.4;
	const X = (mm: number) => ((OFFSET.x + mm) * pt).toFixed(3);
	const Y = (mm: number) => ((PAGE.height - OFFSET.y - mm) * pt).toFixed(3);
	const c = INK.map((v) => (v / 255).toFixed(3)).join(' ');
	const ops: string[] = [`${c} rg`, `${c} RG`];
	for (const s of templateShapes()) {
		if (s.kind === 'circle') {
			// Four curves make a circle.
			const k = 0.5523 * s.r;
			const { x, y, r } = s;
			ops.push(
				`${X(x + r)} ${Y(y)} m`,
				`${X(x + r)} ${Y(y + k)} ${X(x + k)} ${Y(y + r)} ${X(x)} ${Y(y + r)} c`,
				`${X(x - k)} ${Y(y + r)} ${X(x - r)} ${Y(y + k)} ${X(x - r)} ${Y(y)} c`,
				`${X(x - r)} ${Y(y - k)} ${X(x - k)} ${Y(y - r)} ${X(x)} ${Y(y - r)} c`,
				`${X(x + k)} ${Y(y - r)} ${X(x + r)} ${Y(y - k)} ${X(x + r)} ${Y(y)} c`,
				'f'
			);
		} else if (s.kind === 'rect') {
			ops.push(`${((s.width ?? 0.2) * pt).toFixed(3)} w`, s.dash ? `[${(1.5 * pt).toFixed(2)} ${pt.toFixed(2)}] 0 d` : '[] 0 d');
			ops.push(`${X(s.x)} ${Y(s.y + s.h)} ${(s.w * pt).toFixed(3)} ${(s.h * pt).toFixed(3)} re`, 'S');
		} else if (s.kind === 'line') {
			ops.push(`${((s.width ?? 0.2) * pt).toFixed(3)} w`, '[] 0 d', `${X(s.x1)} ${Y(s.y1)} m`, `${X(s.x2)} ${Y(s.y2)} l`, 'S');
		} else {
			// Helvetica's letters are about half as wide as they are high; good enough to centre a label.
			const size = s.size * pt;
			const width = s.text.length * size * 0.5;
			const text = s.text.replace(/([\\()])/g, '\\$1');
			ops.push('BT', `/F1 ${size.toFixed(2)} Tf`, `${(Number(X(s.x)) - width / 2).toFixed(3)} ${Y(s.y)} Td`, `(${text}) Tj`, 'ET');
		}
	}
	const stream = ops.join('\n');
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${(PAGE.width * pt).toFixed(2)} ${(PAGE.height * pt).toFixed(2)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
		`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
	];
	let out = '%PDF-1.4\n';
	const at: number[] = [];
	objects.forEach((body, i) => {
		at.push(out.length);
		out += `${i + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xref = out.length;
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
	out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return out;
}
