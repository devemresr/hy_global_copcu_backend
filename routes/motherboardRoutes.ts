import { Router } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import { normalizeBayiPhone } from '../util/bayiPhone';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import { requireAuth } from '../controllers/auth.helper';
import { validateBody } from '../middleware/validateBody.middleware';

const text = z.string().trim().min(1).max(200);
const phone = text
	.transform(normalizeBayiPhone)
	.pipe(z.string().startsWith('+90'));
const board = z.object({
	brand: text,
	model: text,
	condition: z.enum(['working', 'scrap']),
});
const fields = {
	brand: { type: String, required: true },
	model: { type: String, required: true },
	condition: { type: String, enum: ['working', 'scrap'], required: true },
};
const Board = mongoose.model(
	'Motherboard',
	new mongoose.Schema(fields, { timestamps: true }),
);
const Request = mongoose.model(
	'MotherboardRequest',
	new mongoose.Schema(
		{
			...fields,
			phone: { type: String, required: true, index: true },
			owner: { type: String, index: true, select: false },
		},
		{ timestamps: true },
	),
);
const router = Router();
const HistoryAccess = mongoose.model(
	'MotherboardHistoryAccess',
	new mongoose.Schema({
		_id: String,
		phone: { type: String, required: true },
		expiresAt: { type: Date, expires: 0, required: true },
	}),
);
function token(value: unknown) {
	return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
		? value
		: null;
}
const digest = (value: string) =>
	createHash('sha256').update(value).digest('hex');
router.post(
	'/requests/recover',
	rateLimit({
		windowMs: 15 * 60_000,
		limit: 5,
		standardHeaders: true,
		legacyHeaders: false,
	}),
	validateBody(z.object({ phone })),
	async (req, res) => {
		const key = randomBytes(32).toString('hex');
		const maxAge = 24 * 60 * 60_000;
		await HistoryAccess.create({
			_id: digest(key),
			phone: req.body.phone,
			expiresAt: new Date(Date.now() + maxAge),
		});
		res
			.set('Cache-Control', 'private, no-store')
			.json({ recovery: key, expiresAt: Date.now() + maxAge });
	},
);
router.post('/requests/mine', async (req, res) => {
	res.set('Cache-Control', 'private, no-store');
	const key = token(req.body?.historyKey);
	const recovery = token(req.body?.recovery);
	const access = recovery
		? await HistoryAccess.findOne({
				_id: digest(recovery),
				expiresAt: { $gt: new Date() },
			}).lean()
		: null;
	const filters = [];
	if (key) filters.push({ owner: digest(key) });
	if (access) filters.push({ phone: access.phone });
	const requests = filters.length
		? await Request.find({ $or: filters })
				.select('brand model condition createdAt')
				.sort({ _id: -1 })
				.lean()
		: [];
	res.json({ requests, recovered: Boolean(access) });
});
router.get('/', async (_req, res) => {
	const boards = await Board.find()
		.select('brand model condition')
		.sort({ brand: 1, model: 1 })
		.lean();
	res.json({ boards });
});
router.post('/', ...requireAuth(), validateBody(board), async (req, res) => {
	await Board.create(req.body);
	res.status(201).json({ success: true });
});
router.delete('/:id', ...requireAuth(), async (req, res) => {
	if (
		!mongoose.isObjectIdOrHexString(req.params.id) ||
		!(await Board.findByIdAndDelete(req.params.id))
	) {
		res.status(404).json({ message: 'Anakart bulunamadı.' });
		return;
	}
	res.json({ success: true });
});
router.post(
	'/requests',
	rateLimit({
		windowMs: 600000,
		limit: 10,
		legacyHeaders: false,
		standardHeaders: true,
	}),
	validateBody(
		board.extend({
			phone,
			historyKey: z
				.string()
				.regex(/^[a-f0-9]{64}$/)
				.optional(),
		}),
	),
	async (req, res) => {
		const key = token(req.body.historyKey) ?? randomBytes(32).toString('hex');
		const { brand, model, condition, phone } = req.body;
		await Request.create({
			brand,
			model,
			condition,
			phone,
			owner: digest(key),
		});
		res
			.set('Cache-Control', 'private, no-store')
			.status(201)
			.json({ success: true, historyKey: key });
	},
);
router.get('/requests', ...requireAuth(), async (req, res) => {
	res.set('Cache-Control', 'no-store');
	const page = z.coerce
		.number()
		.int()
		.positive()
		.max(1000000)
		.catch(1)
		.parse(req.query.page);
	const rows = await Request.find()
		.sort({ _id: -1 })
		.skip((page - 1) * 25)
		.limit(26)
		.lean();
	res.json({ requests: rows.slice(0, 25), more: rows.length > 25 });
});
export const motherboardRoutes = router;
