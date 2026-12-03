import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../app';
import { User } from '../../models/User';
import { ProductType } from '../../models/ProductType';
import { Bayi } from '../../models/Bayi';
import { Order } from '../../models/Order';
import { loginAndGetTokens } from '../helpers';
import { Item } from '../../models/Item';
import { writeInventorySnapshot } from '../../services/snapshot/inventorySnapshot.service';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

async function headAdmin() {
	await User.updateOne({}, { $set: { role: 'head_admin' } });
	return 'Bearer ' + (await loginAndGetTokens()).accessToken;
}
describe('product type catalog', () => {
	it('stores optional tooltip text, includes it in snapshots and allows clearing it', async () => {
		const auth = await headAdmin();
		const created = await request(app)
			.post('/items')
			.set('Authorization', auth)
			.send({
				model: 'iPhone',
				bellekTipi: 'IPHONE',
				tooltipText: '  Farklı modeller arasında ayrım yapılmaz.  ',
			})
			.expect(201);
		const id = created.body.item._id;
		expect(created.body.item.tooltipText).toBe(
			'Farklı modeller arasında ayrım yapılmaz.',
		);
		const snapshotPath = join(tmpdir(), `tooltip-${randomUUID()}.json`);
		try {
			await writeInventorySnapshot(snapshotPath);
			const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
			expect(snapshot.items[0].tooltipText).toBe(
				'Farklı modeller arasında ayrım yapılmaz.',
			);
		} finally {
			await unlink(snapshotPath).catch(() => {});
		}
		const updated = await request(app)
			.patch('/items/' + id)
			.set('Authorization', auth)
			.send({ tooltipText: 'Yeni bilgi' })
			.expect(200);
		expect(updated.body.item.tooltipText).toBe('Yeni bilgi');
		await request(app)
			.patch('/items/' + id)
			.set('Authorization', auth)
			.send({ tooltipText: null })
			.expect(200);
		expect((await Item.findById(id).lean())?.tooltipText).toBeNull();
		await request(app)
			.patch('/items/' + id)
			.set('Authorization', auth)
			.send({ tooltipText: 'x'.repeat(2001) })
			.expect(400);
		await request(app)
			.post('/items')
			.set('Authorization', auth)
			.send({ model: 'Tablet', bellekTipi: 'TABLET' })
			.expect(201);
	});
	it('persists per-item visibility and soft deletion without changing its product type', async () => {
		const auth = await headAdmin();
		const item = await Item.create({
			model: 'iPhone',
			bellekTipi: 'IPHONE',
			fiyat: 100,
		});
		const path = '/items/' + item._id;
		const hidden = await request(app)
			.patch(path)
			.set('Authorization', auth)
			.send({ hiddenFromCustomers: true })
			.expect(200);
		expect(hidden.body.item.hiddenFromCustomers).toBe(true);
		expect((await Item.findById(item._id).lean())?.hiddenFromCustomers).toBe(
			true,
		);
		const catalog = await request(app).get('/product-types').expect(200);
		expect(catalog.body.productTypes.IPHONE.active).not.toBe(false);
		const snapshotPath = join(
			tmpdir(),
			`product-visibility-${randomUUID()}.json`,
		);
		try {
			await writeInventorySnapshot(snapshotPath);
			expect(JSON.parse(await readFile(snapshotPath, 'utf8')).items).toEqual(
				[],
			);
		} finally {
			await unlink(snapshotPath).catch(() => {});
		}
		await request(app)
			.patch(path)
			.set('Authorization', auth)
			.send({ hiddenFromCustomers: false })
			.expect(200);
		await request(app).delete(path).set('Authorization', auth).expect(200);
		expect((await Item.findById(item._id).lean())?.deletedAt).toBeInstanceOf(
			Date,
		);
		const list = await request(app).get('/items').expect(200);
		expect(
			list.body.items.some(
				(entry: { _id: string }) => entry._id === String(item._id),
			),
		).toBe(false);
	});
	it('creates, renames, removes and restores a type while preserving purchases and stock', async () => {
		const auth = await headAdmin();
		const product = {
			type: 'KAMERA',
			label: 'Kamera',
			requiresMemorySize: false,
			active: true,
		};
		const save = (body: object) =>
			request(app)
				.put('/product-types/KAMERA')
				.set('Authorization', auth)
				.send(body);
		const created = await save(product).expect(200);
		expect(created.body.productTypes.KAMERA).toEqual({
			label: 'Kamera',
			requiresMemorySize: false,
			active: true,
		});
		expect(created.body.productTypes.status).toBeUndefined();
		const bayi = await Bayi.create({
			name: 'Bayi',
			nameKey: 'bayi',
			phone: '+905551234567',
		});
		const purchase = {
			bayiId: String(bayi._id),
			lines: [
				{ type: 'KAMERA', memoryGb: null, quantity: 2, unitPriceOverride: 100 },
			],
		};
		await request(app)
			.post('/orders')
			.set('Authorization', auth)
			.send(purchase)
			.expect(201);
		await save({ ...product, label: 'Fotoğraf makinesi' }).expect(200);
		const removed = await save({
			...product,
			label: 'Fotoğraf makinesi',
			active: false,
		}).expect(200);
		expect(removed.body.productTypes.KAMERA.active).toBe(false);
		expect((await ProductType.findById('KAMERA').lean())?.active).toBe(false);
		await request(app)
			.post('/orders')
			.set('Authorization', auth)
			.send(purchase)
			.expect(400);
		expect(await Order.countDocuments({ 'lines.type': 'KAMERA' })).toBe(1);
		const stock = await request(app)
			.get('/stock')
			.set('Authorization', auth)
			.expect(200);
		expect(
			stock.body.positions.find(
				(position: { type: string }) => position.type === 'KAMERA',
			).quantity,
		).toBe(2);
		await save(product).expect(200);
		const catalog = await request(app).get('/product-types').expect(200);
		expect(catalog.body.productTypes.KAMERA.active).toBe(true);
	});
	it('returns a validation response for response-metadata rows and missing fields', async () => {
		const auth = await headAdmin();
		const response = await request(app)
			.put('/product-types/status')
			.set('Authorization', auth)
			.send({ type: 'status', active: false })
			.expect(400);
		expect(response.body.message).toBeTruthy();
		expect(await ProductType.countDocuments()).toBe(0);
	});
	it('protects catalog writes and existing memory behavior', async () => {
		const normal = 'Bearer ' + (await loginAndGetTokens()).accessToken;
		const product = {
			type: 'EMMC',
			label: 'eMMC',
			requiresMemorySize: false,
			active: true,
		};
		await request(app)
			.put('/product-types/EMMC')
			.set('Authorization', normal)
			.send(product)
			.expect(403);
		const auth = await headAdmin();
		await request(app)
			.put('/product-types/EMMC')
			.set('Authorization', auth)
			.send(product)
			.expect(409);
	});
});
