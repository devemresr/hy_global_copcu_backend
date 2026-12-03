import mongoose from 'mongoose';

const schema = new mongoose.Schema(
	{
		_id: { type: String, required: true },
		label: { type: String, required: true, maxlength: 80 },
		requiresMemorySize: { type: Boolean, required: true },
		active: { type: Boolean, default: true },
	},
	{ timestamps: true },
);
export const ProductType = mongoose.model('ProductType', schema);
