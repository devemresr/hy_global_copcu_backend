import {
	LOG_ACTIONS,
	LOG_ENTITY_TYPES,
	type FieldChange,
} from '../../models/LogEvent';
import type { StockLot, StoredRestock } from '../stock.service';
import { recordLogEvent } from './recordLogEvent.service';

type Actor = { adminId: string; adminUsername: string };
type Purchase = {
	_id: unknown;
	bayiId?: unknown;
	name: string;
	total: number;
	lines: {
		type: string;
		memoryGb?: number | null;
		quantity: number;
		quantityUnit?: string;
		unitPrice: number;
		total: number;
	}[];
};
type Trade = Purchase | StoredRestock;

function values(trade: Trade | null) {
	const result = new Map<string, string | number>();
	if (!trade) return result;
	if ('requestId' in trade) {
		result.set('Satış türü', trade.mode === 'complete' ? 'Tam' : 'Kısmi');
		result.set('Toplam satış (TL)', trade.totalRevenue);
		result.set('Toplam maliyet (TL)', trade.totalCostOfGoods);
	} else {
		result.set('Bayi', trade.name);
		result.set('Toplam alış (TL)', trade.total);
	}
	trade.lines.forEach((line, index) => {
		const product =
			line.type + (line.memoryGb ? ' ' + line.memoryGb + ' GB' : '');
		const unit =
			!line.quantityUnit || line.quantityUnit === 'piece'
				? 'adet'
				: line.quantityUnit;
		const details =
			'revenue' in line
				? [
						line.suppliers?.map((s) => s.bayiName).join(', '),
						line.revenue + ' TL satış',
						line.costOfGoods + ' TL maliyet',
					]
				: [line.unitPrice + ' TL/birim', line.total + ' TL toplam'];
		result.set(
			index + 1 + '. satır',
			[product, line.quantity + ' ' + unit, ...details]
				.filter(Boolean)
				.join(' / '),
		);
	});
	return result;
}

function changes(before: Trade, after: Trade | null) {
	const old = values(before),
		next = values(after);
	const fields: FieldChange[] = [];
	for (const field of new Set([...old.keys(), ...next.keys()])) {
		const previousValue = old.get(field) ?? null;
		const newValue = next.get(field) ?? null;
		if (previousValue !== newValue)
			fields.push({ field, previousValue, newValue });
	}
	return fields;
}

export function logPurchaseChange(
	actor: Actor,
	before: Purchase,
	after: Purchase | null,
) {
	const current = after ?? before;
	return recordLogEvent({
		...actor,
		action: after
			? LOG_ACTIONS.STOCK_PURCHASE_UPDATE
			: LOG_ACTIONS.STOCK_PURCHASE_DELETE,
		entityType: LOG_ENTITY_TYPES.STOCK_PURCHASE,
		entityId: String(before._id),
		entityKey: 'Alış ' + before._id,
		bayiId: current.bayiId ? String(current.bayiId) : null,
		bayiName: current.name,
		bayis:
			before.bayiId && String(before.bayiId) !== String(current.bayiId)
				? [{ bayiId: String(before.bayiId), bayiName: before.name }]
				: undefined,
		fields: changes(before, after),
		tradeSnapshot: { before, after },
	});
}

export function logSaleChange(
	actor: Actor,
	before: StoredRestock,
	after: StoredRestock | null,
	lots: StockLot[],
) {
	const suppliers = new Map<
		string,
		{ bayiId: string | null; bayiName: string }
	>();
	const byId = new Map(lots.map((lot) => [lot.lotId, lot]));
	for (const line of [...before.lines, ...(after?.lines ?? [])]) {
		// Legacy sales only identify suppliers through their source lots.
		const parties = line.suppliers?.length
			? line.suppliers
			: line.allocations.map((a) => byId.get(a.lotId));
		for (const party of parties) {
			if (party)
				suppliers.set(party.bayiId || party.bayiName, {
					bayiId: party.bayiId || null,
					bayiName: party.bayiName,
				});
		}
	}
	return recordLogEvent({
		...actor,
		action: after
			? LOG_ACTIONS.STOCK_SALE_UPDATE
			: LOG_ACTIONS.STOCK_SALE_DELETE,
		entityType: LOG_ENTITY_TYPES.STOCK_RESTOCK,
		entityId: null,
		entityKey: 'Satış ' + before.requestId,
		bayis: [...suppliers.values()],
		fields: changes(before, after),
		tradeSnapshot: { before, after },
	});
}
