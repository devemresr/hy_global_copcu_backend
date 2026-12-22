import { expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import app from '../../app';
import { Bayi } from '../../models/Bayi';
import { User } from '../../models/User';
import { LogEvent } from '../../models/LogEvent';
import {
	LOG_EVENTS_ROUTES,
	ORDER_ROUTES,
	STOCK_ROUTES,
} from '../../routes/routes.constant';
import { loginAndGetTokens } from '../helpers';
import { sendEmail } from '../../services/email/emailSender.service';
import { loadStock } from '../../services/stock.service';
import {
	issueDeletionCode,
	consumeDeletionCode,
} from '../../services/deletionCode.service';
vi.mock('../../services/email/emailSender.service', () => ({
	sendEmail: vi.fn(async () => {}),
}));
it('binds codes to the account, record and expiration and limits guesses', async () => {
	let code = '';
	await issueDeletionCode('a', '1', async (value) => {
		code = value;
	});
	expect(() => consumeDeletionCode('b', '1', code)).toThrow();
	expect(() => consumeDeletionCode('a', '2', code)).toThrow();
	for (let i = 0; i < 5; i++)
		expect(() => consumeDeletionCode('a', '1', '000000')).toThrow();
	expect(() => consumeDeletionCode('a', '1', code)).toThrow();
	await issueDeletionCode('b', '1', async (value) => {
		code = value;
	});
	const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
	try {
		expect(() => consumeDeletionCode('b', '1', code)).toThrow();
	} finally {
		now.mockRestore();
	}
});
it('edits purchases and sales, rejects stale writes, and restores inventory on verified deletion', async () => {
	const auth = 'Bearer ' + (await loginAndGetTokens()).accessToken;
	const bayiId = '000000000000000000000031';
	await Bayi.create({
		_id: bayiId,
		name: 'Store A',
		nameKey: 'store a',
		phone: '+905551110001',
	});
	const product = { type: 'EMCP', memoryGb: 128, quantityUnit: 'piece' };
	const purchase = (quantity: number) => ({
		bayiId,
		lines: [{ ...product, quantity, unitPriceOverride: 12 }],
	});
	await request(app)
		.post(ORDER_ROUTES.CREATE)
		.set('Authorization', auth)
		.send(purchase(3))
		.expect(201);
	const history = ORDER_ROUTES.LIST + '/history/';
	const row = async (kind: string) =>
		(
			await request(app)
				.get(history + kind + '?page=1')
				.set('Authorization', auth)
				.expect(200)
		).body.rows[0];
	const edit = async (kind: string, input: unknown) => {
		const r = await row(kind);
		const path = history + kind + '/' + r.id;
		await request(app)
			.patch(path)
			.set('Authorization', auth)
			.send({ revision: r.revision, input })
			.expect(200);
		await request(app)
			.patch(path)
			.set('Authorization', auth)
			.send({ revision: r.revision, input })
			.expect(409);
	};
	const unchanged = await row('purchase');
	await request(app)
		.patch(history + 'purchase/' + unchanged.id)
		.set('Authorization', auth)
		.send({ revision: unchanged.revision, input: purchase(3) })
		.expect(400);
	expect((await row('purchase')).revision).toBe(unchanged.revision);
	await edit('purchase', purchase(5));
	const sale = (quantity: number) => ({
		mode: 'partial',
		lines: [{ ...product, bayiId, quantity, revenue: 75 }],
	});
	await request(app)
		.post(STOCK_ROUTES.SALES)
		.set('Authorization', auth)
		.send({ ...sale(4), requestId: randomUUID() })
		.expect(201);
	await edit('sale', { ...sale(2), mode: 'complete' });
	expect((await row('sale')).mode).toBe('partial');
	const linked = await row('purchase');
	await request(app)
		.patch(history + 'purchase/' + linked.id)
		.set('Authorization', auth)
		.send({ revision: linked.revision, input: purchase(1) })
		.expect(409);
	const rejected = await request(app)
		.post(history + 'purchase/' + linked.id + '/code')
		.set('Authorization', auth)
		.send({ revision: linked.revision })
		.expect(409);
	expect(rejected.body.message).toContain('satışta');
	expect(sendEmail).not.toHaveBeenCalled();
	const edited = await row('sale');
	await request(app)
		.patch(history + 'sale/' + edited.id)
		.set('Authorization', auth)
		.send({ revision: edited.revision, input: sale(2) })
		.expect(400);
	await request(app)
		.patch(history + 'sale/' + edited.id)
		.set('Authorization', auth)
		.send({ revision: edited.revision, input: sale(6) })
		.expect(400);
	await edit('sale', {
		...sale(2),
		lines: [{ ...sale(2).lines[0], revenue: 55 }],
	});
	expect((await row('sale')).lines[0].suppliers[0].revenue).toBe(55);
	expect((await loadStock()).lots[0].remaining).toBe(3);
	for (const kind of ['sale', 'purchase']) {
		const { id, revision } = await row(kind);
		const path = history + kind + '/' + id;
		const remove = (code: string) =>
			request(app)
				.delete(path)
				.set('Authorization', auth)
				.send({ revision, code });
		await request(app)
			.post(path + '/code')
			.set('Authorization', auth)
			.send({ revision })
			.expect(200);
		const message = vi.mocked(sendEmail).mock.calls.at(-1)![0];
		expect(message.to).toBe((await User.findOne())!.email);
		await remove('000000').expect(400);
		await remove(String(message.text).match(/: (\d{6})\./)![1]).expect(200);
		expect(await row(kind)).toBeUndefined();
		if (kind === 'sale') expect((await loadStock()).lots[0].remaining).toBe(5);
	}

	await request(app)
		.post(ORDER_ROUTES.CREATE)
		.set('Authorization', auth)
		.send(purchase(5))
		.expect(201);
	const converted = await row('purchase');
	const conversionId = randomUUID();
	const convert = () =>
		request(app)
			.post('/stock/conversions')
			.set('Authorization', auth)
			.send({
				requestId: conversionId,
				lines: [
					{
						sourceLotId: converted.id + ':0',
						fromQuantity: 2,
						fromUnit: 'piece',
						toUnit: 'g',
						toQuantity: 500,
					},
				],
			});
	await convert().expect(201);
	await convert().expect(200);
	const blocked = await request(app)
		.post(history + 'purchase/' + converted.id + '/code')
		.set('Authorization', auth)
		.send({ revision: converted.revision })
		.expect(409);
	expect(blocked.body.message).toContain(conversionId.slice(-8));
	const audit = await LogEvent.find({
		tradeSnapshot: { $exists: true },
	}).lean();
	expect(audit).toHaveLength(5);
	const admin = await User.findOne().orFail();
	for (const event of audit) {
		expect(String(event.adminId)).toBe(String(admin._id));
		expect(event.adminUsername).toBe(admin.username);
		expect(event.createdAt).toBeInstanceOf(Date);
	}
	const purchaseEvent = audit.find((e) => e.action === 'stock:purchase_update');
	expect(String(purchaseEvent?.entityId)).toBe(unchanged.id);
	expect(purchaseEvent).toMatchObject({
		tradeSnapshot: { before: { total: 36 }, after: { total: 60 } },
		fields: expect.arrayContaining([
			{ field: 'Toplam alış (TL)', previousValue: 36, newValue: 60 },
		]),
	});
	expect(
		audit.find((e) => e.action === 'stock:purchase_delete')?.tradeSnapshot,
	).toMatchObject({ before: { lines: [{ quantity: 5 }] }, after: null });
	const saleEdits = audit.filter((e) => e.action === 'stock:sale_update');
	expect(saleEdits).toHaveLength(2);
	expect(
		saleEdits.find((e) => e.fields.some((f) => f.newValue === 55))
			?.tradeSnapshot,
	).toMatchObject({
		before: { totalRevenue: 75 },
		after: { totalRevenue: 55 },
	});
	expect(
		audit.find((e) => e.action === 'stock:sale_delete')?.tradeSnapshot,
	).toMatchObject({
		before: { requestId: edited.id, totalRevenue: 55 },
		after: null,
	});
	const { body } = await request(app)
		.get(LOG_EVENTS_ROUTES.LIST)
		.query({ bayiId })
		.set('Authorization', auth)
		.expect(200);
	expect(
		body.events.filter(
			(e: { action: string }) => e.action === 'stock:conversion_create',
		),
	).toMatchObject([
		{
			fields: [
				{ newValue: conversionId },
				{
					previousValue: '2 adet',
					newValue: expect.stringContaining(converted.id),
				},
			],
		},
	]);
	for (const event of audit) {
		const listed = body.events.find(
			(e: { _id: string }) => e._id === String(event._id),
		);
		expect(listed).toBeDefined();
		expect(listed).not.toHaveProperty('tradeSnapshot');
	}
});
