import { z } from '../util/zodTurkish';
import { isPowerOfTwo, STORAGE_POWER_WARNING } from '../util/storageSize';

export const CURRENCY_VALUES = ['TRY', 'USD'] as const;
export const currencySchema = z.enum(CURRENCY_VALUES);
export type Currency = z.infer<typeof currencySchema>;

export const PRICE_UNIT_VALUES = ['piece', 'kg', 'g'] as const;
export const priceUnitSchema = z.enum(PRICE_UNIT_VALUES);
export type PriceUnit = z.infer<typeof priceUnitSchema>;

export const STORAGE_UNIT_VALUES = ['GB', 'TB'] as const;
export const storageUnitSchema = z.enum(STORAGE_UNIT_VALUES);
export type StorageUnit = z.infer<typeof storageUnitSchema>;

// The canonical shape of an item's editable fields and what a valid value
// looks like for each - ItemData's paraBirimi/model types (models/Item.ts),
// items.controller.ts's create/update handling, and EDITABLE_ITEM_FIELDS
// below all derive from this instead of a hand-maintained field list plus
// ad hoc `typeof`/range checks scattered across the controller. depolama/
// fiyat each split into a plain magnitude plus a required unit
// (depolamaBirimi/paraBirimi) rather than one combined string like "128GB".
export const editableItemFieldsSchema = z.object({
	model: z.string().trim().min(1, 'Model girin.'),
	tooltipText: z.string().trim().max(2000).nullable().optional(),
	bellekTipi: z.string().trim().min(1).nullable().optional(),
	depolama: z
		.number()
		.positive('Depolama kapasitesi sıfırdan büyük bir sayı olmalıdır.')
		.refine(isPowerOfTwo, STORAGE_POWER_WARNING)
		.nullable(),
	depolamaBirimi: storageUnitSchema,
	ram: z.string().trim().min(1).nullable().optional(),
	fiyat: z
		.number()
		.nonnegative('Fiyat sıfır veya daha büyük bir sayı olmalıdır.')
		.nullable(),
	paraBirimi: currencySchema,
	fiyatBirimi: priceUnitSchema.optional(),
});

// Create only requires model - the rest fall back to the schema's own
// defaults/nullability (paraBirimi/depolamaBirimi still aren't optional here
// since Mongoose's own default only applies when the key is absent from the
// insert doc at all, and `.partial()` is what makes a key absent-able).
export const createItemSchema = editableItemFieldsSchema.partial({
	bellekTipi: true,
	depolama: true,
	depolamaBirimi: true,
	ram: true,
	fiyat: true,
	paraBirimi: true,
});

// A PATCH only ever sends the fields it's actually changing.
export const updateItemSchema = editableItemFieldsSchema
	.partial()
	.extend({ hiddenFromCustomers: z.boolean().optional() });

// Capped at 1000 ids mostly as abuse/typo insurance - BulkEditPanel's filter
// conditions could in principle match far more rows than anyone actually
// means to touch in one request.
export const bulkUpdateItemsSchema = z.object({
	ruleOverrideRevision: z.number().int().nonnegative().optional(),
	ids: z
		.array(z.string().regex(/^[0-9a-fA-F]{24}$/, 'Ürün kimliği geçersiz.'))
		.min(1, 'En az bir ürün seçin.')
		.max(1000, 'Tek seferde en fazla 1000 ürün güncelleyebilirsiniz.'),
	fields: updateItemSchema.refine((fields) => Object.keys(fields).length > 0, {
		message: 'Güncellenecek en az bir alan seçin.',
	}),
});

export type CreateItemInput = z.infer<typeof createItemSchema>;
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
export type BulkUpdateItemsInput = z.infer<typeof bulkUpdateItemsSchema>;

export const bulkDeleteItemsSchema = z
	.object({
		ids: z
			.array(z.string().regex(/^[0-9a-fA-F]{24}$/, 'Ürün kimliği geçersiz.'))
			.min(1, 'En az bir ürün seçin.')
			.max(1000, 'Tek seferde en fazla 1000 ürün silebilirsiniz.')
			.transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]),
	})
	.strict();
export type BulkDeleteItemsInput = z.infer<typeof bulkDeleteItemsSchema>;

export const EDITABLE_ITEM_FIELDS = Object.keys(
	editableItemFieldsSchema.shape,
) as (keyof typeof editableItemFieldsSchema.shape)[];
