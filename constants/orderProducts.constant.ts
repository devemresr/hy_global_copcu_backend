export const ORDER_MEMORY_SIZES = [8, 16, 32, 64, 128, 256, 512, 1024] as const;
export const DEFAULT_ORDER_PRODUCT_TYPES: Record<
	string,
	{ label: string; requiresMemorySize: boolean; active?: boolean }
> = {
	EMMC: { label: 'eMMC', requiresMemorySize: true },
	EMCP: { label: 'eMCP', requiresMemorySize: true },
	IPHONE: { label: 'iPhone', requiresMemorySize: false },
	TABLET: { label: 'Tablet', requiresMemorySize: false },
};
export const ORDER_PRODUCT_TYPES: typeof DEFAULT_ORDER_PRODUCT_TYPES = {
	...DEFAULT_ORDER_PRODUCT_TYPES,
};
export const ORDER_QUANTITY_UNITS = ['piece', 'kg', 'g'] as const;
