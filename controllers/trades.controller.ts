import { stockConversionLines } from '../services/stockConversionLines';
import { formatZodError } from '../util/formatZodError';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from '../util/zodTurkish';
import { Order } from '../models/Order';
import { StockRestock } from '../models/StockRestock';
import { StockSale } from '../models/StockSale';
import { User } from '../models/User';
import { requireUserId } from './auth.helper';
import { buildOrder } from './orders.controller';
import { createOrderSchema } from '../schemas/order.schema';
import { stockSaleSchema } from '../schemas/stock.schema';
import {
	loadStock,
	reviseSale,
	withStockWrite,
	type StoredRestock,
} from '../services/stock.service';
import {
	consumeDeletionCode,
	issueDeletionCode,
} from '../services/deletionCode.service';
import { sendEmail } from '../services/email/emailSender.service';
import {
	ConflictError,
	ValidationError,
	NotFoundError,
	UnauthorizedError,
} from '../errors/HttpError';
import { handleHttpError } from '../errors/handleHttpError';
import logger from '../util/logger';
import {
	logPurchaseChange,
	logSaleChange,
} from '../services/logEvents/tradeLog.service';

function linkedStock(
	state: Awaited<ReturnType<typeof loadStock>>,
	orderId: string,
	index?: number,
) {
	const matches = (id: string) =>
		index === undefined
			? id.startsWith(orderId + ':')
			: id === orderId + ':' + index;
	const conversion = state.conversions.find((operation) =>
		stockConversionLines(operation).some((line) => matches(line.sourceLotId)),
	);
	if (conversion)
		return (
			'Bu alıştaki ürünlerin bir kısmı için stok birimi dönüştürüldü (dönüşüm ' +
			conversion.requestId.slice(-8) +
			'). Dönüşüm kaydı bu alışa bağlı olduğu için alış silinemez.'
		);
	const sale = state.book.operations.find((operation) =>
		operation.lines.some((line) =>
			line.allocations.some((a) => matches(a.lotId)),
		),
	);
	if (sale)
		return (
			'Bu alıştaki ürünler ' +
			sale.requestId.slice(-8) +
			' numaralı satışta kullanıldı. Alışı silmek için önce Satış geçmişinden bu satışı düzeltin veya silin.'
		);
}
const kindSchema = z.enum(['purchase', 'sale']);
const revision = (record: unknown) =>
	createHash('sha256').update(JSON.stringify(record)).digest('hex');
function saleRow(sale: StoredRestock) {
	return {
		id: sale.requestId,
		createdAt: sale.createdAt,
		mode: sale.mode,
		lines: sale.lines,
		total: sale.totalRevenue,
		revision: revision(sale),
	};
}
export async function tradeHistory(req: Request, res: Response) {
	try {
		const kind = kindSchema.parse(req.params.kind);
		const page = z.coerce
			.number()
			.int()
			.min(1)
			.max(1000000)
			.parse(req.query.page);
		const offset = (page - 1) * 10;
		if (kind === 'purchase') {
			const orders = await Order.find()
				.sort({ createdAt: -1, _id: -1 })
				.skip(offset)
				.limit(11)
				.lean();
			res.json({
				more: orders.length > 10,
				rows: orders.slice(0, 10).map((order) => ({
					...order,
					id: String(order._id),
					revision: revision(order),
				})),
			});
		} else {
			const sales = (await loadStock()).book.operations
				.reverse()
				.slice(offset, offset + 11);
			res.json({
				more: sales.length > 10,
				rows: sales.slice(0, 10).map(saleRow),
			});
		}
	} catch (error) {
		handleHttpError(
			error instanceof z.ZodError
				? new ValidationError(formatZodError(error))
				: error,
			res,
			logger,
		);
	}
}

export async function changeTrade(req: Request, res: Response) {
	try {
		const userId = requireUserId(req);
		const kind = kindSchema.parse(req.params.kind);
		const id = (
			kind === 'purchase'
				? z.string().regex(/^[0-9a-f]{24}$/)
				: z.string().uuid()
		).parse(req.params.id);
		const expected = z.string().length(64).parse(req.body?.revision);
		const user = await User.findById(userId).select('email username').lean();
		if (!user) throw new UnauthorizedError();
		const actor = { adminId: userId, adminUsername: user.username };
		const target = [user.email, kind, id, expected].join('/');
		const check = (record: unknown) => {
			if (!record) throw new NotFoundError('İşlem');
			if (revision(record) !== expected)
				throw new ConflictError('Kayıt değişti. Listeyi yenileyin.');
		};
		if (req.method === 'POST') {
			check(
				kind === 'purchase'
					? await Order.findById(id).lean()
					: (await loadStock()).book.operations.find((s) => s.requestId === id),
			);
			if (kind === 'purchase') {
				const reason = linkedStock(await loadStock(), id);
				if (reason) throw new ConflictError(reason);
			}
			await issueDeletionCode(userId, target, (code) =>
				sendEmail({
					to: user.email,
					subject: 'HY Global - Silme onayı',
					text:
						(kind === 'purchase' ? 'Alış' : 'Satış') +
						' ' +
						id +
						' için silme kodunuz: ' +
						code +
						'. Kod 5 dakika geçerlidir. Bu işlemi siz başlatmadıysanız kodu paylaşmayın.',
				}),
			);
			res.json({ sent: true });
			return;
		}
		const deleting = req.method === 'DELETE';
		await withStockWrite(async () => {
			const state = await loadStock();
			const verify = () =>
				consumeDeletionCode(
					userId,
					target,
					z
						.string()
						.regex(/^\d{6}$/)
						.parse(req.body.code),
				);
			if (kind === 'sale') {
				const sale = state.book.operations.find((s) => s.requestId === id);
				if (!sale) throw new NotFoundError('Satış');
				check(sale);
				let updated: StoredRestock | null = null;
				if (deleting) {
					verify();
					const result = await StockRestock.deleteOne({ _id: id });
					if (!result.deletedCount) {
						const legacy = await StockSale.deleteOne({ _id: id });
						if (!legacy.deletedCount) throw new NotFoundError('Satış');
					}
				} else {
					const input = stockSaleSchema.parse({
						...req.body.input,
						requestId: id,
					});
					updated = await reviseSale(input, sale);
				}
				await logSaleChange(actor, sale, updated, state.lots);
				return;
			}
			const original = await Order.findById(id).lean();
			if (!original) throw new NotFoundError('Alış');
			check(original);
			const replacement = deleting
				? null
				: await buildOrder(createOrderSchema.parse(req.body.input), userId);
			if (
				replacement &&
				String(original.bayiId) === String(replacement.bayiId) &&
				replacement.lines.length === original.lines.length &&
				replacement.lines.every((next, i) => {
					const old = original.lines[i];
					return (
						old.type === next.type &&
						(old.memoryGb ?? null) === next.memoryGb &&
						(old.quantityUnit ?? 'piece') === next.quantityUnit &&
						old.quantity === next.quantity &&
						old.total === next.total
					);
				})
			)
				throw new ValidationError('Alışta değişiklik yapılmadı.');
			for (const [index, line] of original.lines.entries()) {
				const lot = state.purchaseLots.find(
					(l) => l.lotId === id + ':' + index,
				);
				if (!lot || lot.remaining === lot.quantity) continue;
				const next = replacement?.lines[index];
				if (
					!next ||
					next.type !== line.type ||
					next.memoryGb !== (line.memoryGb ?? null) ||
					next.quantityUnit !== (line.quantityUnit ?? 'piece') ||
					String(replacement?.bayiId) !== lot.bayiId ||
					next.quantity / (next.quantityUnit === 'g' ? 1000 : 1) + 0.0000001 <
						lot.quantity - lot.remaining
				)
					throw new ConflictError(
						deleting
							? (linkedStock(state, id, index) ??
								'Stok hareketi bulunan alış silinemez.')
							: index +
								1 +
								'. satırdaki ürünün bir kısmı satıldı veya birimi dönüştürüldü. Bayiyi, ürünü ve birimi koruyun. Miktar kullanılan ' +
								Number(
									(
										(lot.quantity - lot.remaining) *
										(line.quantityUnit === 'g' ? 1000 : 1)
									).toFixed(3),
								).toLocaleString('tr-TR') +
								' ' +
								(line.quantityUnit === 'piece' || !line.quantityUnit
									? 'adet'
									: line.quantityUnit) +
								' miktarının altına düşemez.',
					);
			}
			if (!replacement) {
				verify();
				const result = await Order.deleteOne({ _id: id });
				if (!result.deletedCount) throw new NotFoundError('Alış');
				await logPurchaseChange(actor, original, null);
			} else {
				const { name, bayiId, bayiPhone, lines, unitTotals, total, quantity } =
					replacement;
				// Preserve historical catalog prices and precision on unchanged products.
				for (const line of lines) {
					const old = original.lines.find(
						(l) =>
							l.type === line.type &&
							(l.memoryGb ?? null) === line.memoryGb &&
							(l.quantityUnit ?? 'piece') === line.quantityUnit,
					);
					if (!old) continue;
					if (old.quantity === line.quantity && old.total === line.total)
						line.unitPrice = old.unitPrice;
					line.originalUnitPrice = old.originalUnitPrice ?? null;
					line.priceAdjustment =
						line.originalUnitPrice === null
							? null
							: Math.round((line.unitPrice - line.originalUnitPrice) * 100) /
								100;
				}
				const updated = await Order.findOneAndUpdate(
					{ _id: id },
					{
						$set: {
							name,
							bayiId,
							bayiPhone,
							lines,
							unitTotals,
							total,
							quantity,
						},
					},
					{ runValidators: true, returnDocument: 'after' },
				).lean();
				if (!updated) throw new NotFoundError('Alış');
				await logPurchaseChange(actor, original, updated);
			}
		});
		logger.info(
			{ userId, kind, id, action: deleting ? 'delete' : 'update' },
			'Trade changed',
		);
		res.json({ success: true });
	} catch (error) {
		handleHttpError(
			error instanceof z.ZodError
				? new ValidationError(formatZodError(error))
				: error,
			res,
			logger,
		);
	}
}
