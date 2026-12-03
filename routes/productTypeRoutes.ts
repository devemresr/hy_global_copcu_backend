import { Router } from 'express';
import { z } from '../util/zodTurkish';
import { ProductType } from '../models/ProductType';
import { loadProductCatalog } from '../services/productCatalog.service';
import { requireAuth } from '../controllers/auth.helper';
import { requireHeadAdmin } from '../middleware/authorize.middleware';
import { handleHttpError } from '../errors/handleHttpError';
import { ConflictError, ValidationError } from '../errors/HttpError';
import logger from '../util/logger';
import { validateBody } from '../middleware/validateBody.middleware';

const inputSchema = z
	.object({
		type: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
		label: z.string().trim().min(1).max(80),
		requiresMemorySize: z.boolean(),
		active: z.boolean().default(true),
	})
	.strict();

export default function productTypeRoutes() {
	const router = Router();
	router.get('/product-types', async (_req, res) => {
		try {
			res.json({ productTypes: await loadProductCatalog() });
		} catch (error) {
			handleHttpError(error, res, logger);
		}
	});
	router.put(
		'/product-types/:type',
		...requireAuth(),
		requireHeadAdmin,
		validateBody(inputSchema),
		async (req, res) => {
			try {
				const input = inputSchema.parse(req.body);
				if (input.type !== req.params.type)
					throw new ValidationError('Ürün kodu değiştirilemez.');
				const catalog = await loadProductCatalog();
				const existing = catalog[input.type];
				// Product identity and memory behavior must stay stable for stock and history.
				if (
					existing &&
					existing.requiresMemorySize !== input.requiresMemorySize
				)
					throw new ConflictError(
						'Mevcut ürünün bellek özelliği değiştirilemez. Yeni bir tür ekleyin.',
					);
				const saved = await ProductType.findOneAndUpdate(
					{ _id: input.type, requiresMemorySize: input.requiresMemorySize },
					{
						$set: { label: input.label, active: input.active },
						$setOnInsert: { requiresMemorySize: input.requiresMemorySize },
					},
					{ upsert: true, runValidators: true, new: true },
				);
				if (!saved)
					throw new ConflictError('Ürün türü değişti. Listeyi yenileyin.');
				res.json({ productTypes: await loadProductCatalog() });
			} catch (error) {
				handleHttpError(error, res, logger);
			}
		},
	);
	return router;
}
