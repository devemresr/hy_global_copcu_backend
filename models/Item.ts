import mongoose, { Types } from 'mongoose';
import type { DocumentWithTimestamps } from './User';
import {
	CURRENCY_VALUES,
	STORAGE_UNIT_VALUES,
	PRICE_UNIT_VALUES,
} from '../schemas/item.schema';
import type { Currency, StorageUnit, PriceUnit } from '../schemas/item.schema';
import { isPowerOfTwo, STORAGE_POWER_WARNING } from '../util/storageSize';

const { Schema } = mongoose;

const itemSchema = new Schema<TimeStampedItem>(
	{
		uretici: { type: String, required: false },
		ram: { type: String, required: false },
		eslesmeTuru: { type: String, required: false },
		bellekTipi: { type: String, required: false },
		sorgulananDeger: { type: String, required: false },
		model: { type: String, required: true, index: true },
		tooltipText: { type: String, trim: true, maxlength: 2000, default: null },
		depolama: {
			type: Number,
			required: false,
			default: null,
			validate: {
				validator: (value: number | null) =>
					value == null || isPowerOfTwo(value),
				message: STORAGE_POWER_WARNING,
			},
		},
		depolamaBirimi: {
			type: String,
			enum: STORAGE_UNIT_VALUES,
			required: true,
			default: 'GB',
		},
		fiyat: { type: Number, required: false, default: null },
		fiyatBirimi: {
			type: String,
			enum: PRICE_UNIT_VALUES,
			required: true,
			default: 'piece',
		},
		paraBirimi: {
			type: String,
			enum: CURRENCY_VALUES,
			required: true,
			default: 'TRY',
		},
		// Global version of this item's last write - see
		// services/sync/version.service.ts.
		version: { type: Number, required: true, default: 0, index: true },
		// Soft delete, so GET /items/changes can report a removal.
		deletedAt: { type: Date, default: null },
		hiddenFromCustomers: { type: Boolean, default: false },
	},
	{ timestamps: true, collection: 'items' },
);

export const Item = mongoose.model<TimeStampedItem>('Item', itemSchema);

export type ItemData = {
	tooltipText?: string | null;
	hiddenFromCustomers?: boolean;
	uretici?: string | null;
	ram?: string | null;
	eslesmeTuru?: string | null;
	bellekTipi?: string | null;
	sorgulananDeger?: string | null;
	model: string;
	depolama?: number | null;
	depolamaBirimi: StorageUnit;
	fiyat: number | null;
	paraBirimi: Currency;
	fiyatBirimi?: PriceUnit;
};

export type TimeStampedItem = DocumentWithTimestamps<ItemData> & {
	_id: Types.ObjectId;
	version: number;
	deletedAt: Date | null;
};
