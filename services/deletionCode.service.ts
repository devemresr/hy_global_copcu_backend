import { randomInt } from 'node:crypto';
import { ValidationError } from '../errors/HttpError';

// Same single-process lifetime as the stock write queue. A restart invalidates pending codes.
const pending = new Map<
	string,
	{
		target: string;
		code: string;
		expires: number;
		attempts: number;
		sentAt: number;
	}
>();
export async function issueDeletionCode(
	user: string,
	target: string,
	deliver: (code: string) => Promise<void>,
) {
	const now = Date.now();
	const last = pending.get(user);
	if (last && now - last.sentAt < 60000)
		throw new ValidationError('Yeni kod için bir dakika bekleyin.');
	const entry = {
		target,
		code: String(randomInt(100000, 1000000)),
		expires: now + 300000,
		attempts: 5,
		sentAt: now,
	};
	pending.set(user, entry);
	const clear = () => {
		if (pending.get(user) === entry) pending.delete(user);
	};
	const timer = setTimeout(clear, 300000);
	timer.unref();
	try {
		await deliver(entry.code);
	} catch (error) {
		clearTimeout(timer);
		clear();
		throw error;
	}
}
export function consumeDeletionCode(
	user: string,
	target: string,
	code: string,
) {
	const entry = pending.get(user);
	if (
		!entry ||
		entry.target !== target ||
		entry.expires <= Date.now() ||
		entry.attempts-- <= 0 ||
		entry.code !== code
	)
		throw new ValidationError(
			'Kod geçersiz veya süresi doldu. Yeni kod isteyin.',
		);
	pending.delete(user);
}
