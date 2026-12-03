import { ProductType } from '../models/ProductType';
import {
	ORDER_PRODUCT_TYPES,
	DEFAULT_ORDER_PRODUCT_TYPES,
} from '../constants/orderProducts.constant';

// Keep the object identity used by synchronous validators and report helpers.
export async function loadProductCatalog() {
	const saved = await ProductType.find().sort({ createdAt: 1 }).lean();
	for (const type of Object.keys(ORDER_PRODUCT_TYPES))
		delete ORDER_PRODUCT_TYPES[type];
	Object.assign(ORDER_PRODUCT_TYPES, DEFAULT_ORDER_PRODUCT_TYPES);
	for (const product of saved) {
		ORDER_PRODUCT_TYPES[product._id] = {
			label: product.label,
			requiresMemorySize: product.requiresMemorySize,
			active: product.active,
		};
	}
	return ORDER_PRODUCT_TYPES;
}
