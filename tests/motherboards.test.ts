import { expect, it } from 'vitest';
import request from 'supertest';
import app from '../app';
import { loginAndGetTokens } from './helpers';

const path = '/motherboards';
const board = {
	brand: 'Özel marka',
	model: 'A-12 / Pro',
	condition: 'working',
};
it('keeps inventory public and requests private, including requests for unavailable models', async () => {
	const auth = 'Bearer ' + (await loginAndGetTokens()).accessToken;
	const inquiry = { ...board, condition: 'scrap', phone: '+905551110001' };
	await request(app).post(path).send(board).expect(401);
	await request(app)
		.get(path + '/requests')
		.expect(401);
	const customer = request.agent(app);
	const submitted = await customer
		.post(path + '/requests')
		.send(inquiry)
		.expect(201);
	expect(submitted.headers['set-cookie']).toBeUndefined();
	const history = await customer
		.post(path + '/requests/mine')
		.send({ historyKey: submitted.body.historyKey })
		.expect(200);
	expect(history.body.requests).toMatchObject([
		{ brand: board.brand, condition: 'scrap' },
	]);
	expect(history.body.requests[0]).not.toHaveProperty('phone');
	const restored = request.agent(app);
	const recovered = await restored
		.post(path + '/requests/recover')
		.send({ phone: '0555 111 00 01' })
		.expect(200);
	expect(recovered.headers['set-cookie']).toBeUndefined();
	const result = await restored
		.post(path + '/requests/mine')
		.send({ recovery: recovered.body.recovery })
		.expect(200);
	expect(result.body.requests).toEqual(history.body.requests);
	const other = await restored
		.post(path + '/requests/recover')
		.send({ phone: '0532 123 45 67' })
		.expect(200);
	expect(
		(
			await restored
				.post(path + '/requests/mine')
				.send({ recovery: other.body.recovery })
		).body.requests,
	).toEqual([]);
	expect(
		(
			await request(app)
				.post(path + '/requests/mine')
				.send({})
		).body.requests,
	).toEqual([]);
	const inbox = await request(app)
		.get(path + '/requests')
		.set('Authorization', auth)
		.expect(200);
	expect(inbox.body.requests).toMatchObject([inquiry]);
	await request(app)
		.post(path)
		.set('Authorization', auth)
		.send({ ...board, phone: 'private' })
		.expect(201);
	const list = await request(app).get(path).expect(200);
	expect(list.body.boards).toEqual([{ ...board, _id: expect.any(String) }]);
	const url = path + '/' + list.body.boards[0]._id;
	await request(app).delete(url).expect(401);
	await request(app).delete(url).set('Authorization', auth).expect(200);
	expect((await request(app).get(path)).body.boards).toEqual([]);
	expect(
		(
			await request(app)
				.get(path + '/requests')
				.set('Authorization', auth)
		).body.requests,
	).toHaveLength(1);
});
it('rejects missing fields, objects and unknown conditions', async () => {
	for (const invalid of [
		{ phone: ' ' },
		{ phone: '123' },
		{ phone: '+442079460018' },
		{ brand: { $ne: null } },
		{ model: '' },
		{ condition: 'other' },
	]) {
		await request(app)
			.post(path + '/requests')
			.send({ ...board, phone: '0555 111 00 01', ...invalid })
			.expect(400);
	}
});
