import { describe, expect, it } from 'vitest';
import { addRow, drawerContents, drawerStates, emptyDrawer, emptyInventory, isFull, toCsv, totalValue, type LogRow } from './inventory';

const row = (over: Partial<LogRow>): LogRow => ({ time: Date.UTC(2026, 11, 24, 10, 0, 0), code: 'OGN 040/298', id: 'ogn-040-298', name: 'Seal of Rage', drawer: 3, kind: 'sorted', price: 0.4, ms: 212.4, check: '', ...over });

describe('inventory', () => {
	it('counts cards, value and fill level per drawer', () => {
		const inv = emptyInventory();
		for (let i = 0; i < 9; i++) addRow(inv, row({}));
		addRow(inv, row({ drawer: 10, kind: 'reject', code: '', id: '', name: '', price: null }));
		addRow(inv, row({ drawer: 4, price: 12.5, id: 'x', name: 'Dear' }));
		const states = drawerStates(inv, [100, 100, 10, 20, 50, 50, 50, 50, 50, 1]);
		expect(states[2]).toMatchObject({ drawer: 3, count: 9, level: 1, value: 3.6, unpriced: 0 });
		expect(states[3]).toMatchObject({ count: 1, level: 0, value: 12.5 });
		expect(states[9]).toMatchObject({ count: 1, level: 2, unpriced: 1 });
		expect(isFull(inv, [0, 0, 9], 3)).toBe(true);
		expect(isFull(inv, [0, 0, 10], 3)).toBe(false);
		expect(isFull(inv, [0, 0, 0], 3)).toBe(false); // capacity 0 = no limit
		expect(totalValue(inv)).toBe(16.1);
	});

	it('ignores a row without a real drawer', () => {
		const inv = emptyInventory();
		addRow(inv, row({ drawer: 0 }));
		addRow(inv, row({ drawer: 11 }));
		expect(inv.log).toHaveLength(0);
	});

	it('emptying a drawer keeps the log', () => {
		const inv = emptyInventory();
		addRow(inv, row({}));
		addRow(inv, row({ drawer: 5 }));
		emptyDrawer(inv, 3);
		expect(inv.drawers[3]).toEqual([]);
		expect(inv.drawers[5]).toEqual([1]);
		expect(inv.log).toHaveLength(2);
		addRow(inv, row({}));
		expect(drawerStates(inv, [])[2].count).toBe(1);
	});

	it('lists what is in a drawer, grouped, dearest first', () => {
		const inv = emptyInventory();
		addRow(inv, row({}));
		addRow(inv, row({}));
		addRow(inv, row({ id: 'b', code: 'SFD 001/221', name: 'Big one', price: 7 }));
		addRow(inv, row({ id: '', code: '', name: '', price: null }));
		expect(drawerContents(inv, 3).map((p) => [p.name, p.count, p.total])).toEqual([
			['Big one', 1, 7],
			['Seal of Rage', 2, 0.8],
			['not read', 1, 0]
		]);
		expect(drawerContents(inv, 9)).toEqual([]);
	});

	it('writes a CSV that a spreadsheet reads', () => {
		const csv = toCsv([row({}), row({ name: 'Jayce, "Hammer" in Hand', price: null, check: 'CHECK drawer 3' })]);
		expect(csv.split('\n')).toEqual([
			'time,code,name,drawer,price_eur,look_ms,kind,card_id,check,one_of,taken_on_list',
			'2026-12-24T10:00:00.000Z,OGN 040/298,Seal of Rage,3,0.40,212,sorted,ogn-040-298,,,',
			'2026-12-24T10:00:00.000Z,OGN 040/298,"Jayce, ""Hammer"" in Hand",3,,212,sorted,ogn-040-298,CHECK drawer 3,,',
			''
		]);
	});
});
