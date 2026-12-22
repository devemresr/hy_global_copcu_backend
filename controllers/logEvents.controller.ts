import {
	loadPartyDirectory,
	resolveLogPartyIdentity,
	type PartyIdentityEvent,
} from '../services/partyIdentity.service';
import type { Request, Response } from 'express';
import { LogEvent, LOG_ENTITY_TYPES } from '../models/LogEvent';
import type { PipelineStage } from 'mongoose';
import { logEventsQuerySchema } from '../schemas/logEvent.schema';
import { ValidationError } from '../errors/HttpError';
import { handleHttpError } from '../errors/handleHttpError';
import { formatZodError } from '../util/formatZodError';
import logger from '../util/logger';

// Query params can't go through validateBody.middleware.ts the way a POST/
// PATCH body does - Express 5 makes req.query a getter, so reassigning it
// the way validateBody reassigns req.body isn't safe. Parsed here instead.
function parseQuery(req: Request) {
	const result = logEventsQuerySchema.safeParse(req.query);
	if (!result.success) {
		throw new ValidationError(formatZodError(result.error));
	}
	return result.data;
}

// A bulk edit writes one raw document per row it touches, all sharing one
// batchId (see LogEvent model's own comment) - paginating over raw documents
// the way a plain `.find().skip().limit()` would means a single bulk edit's
// rows can land on several different pages, each looking like its own
// separate bulk event. Grouping first (batchId when set, each document's own
// _id otherwise, so a solo edit is still its own group of one) and paginating
// over *those* groups is what keeps a bulk edit as the one logical event it
// actually was, and keeps `total`/`totalPages` counting real events instead
// of raw rows.
const GROUP_BY_BATCH_OR_SELF = { $ifNull: ['$batchId', '$_id'] };

// Items and site settings share one log_events collection (see LogEvent's
// comment), so this lists across both rather than needing a route per entity.
export const listLogEvents = async (
	req: Request,
	res: Response,
): Promise<void> => {
	const log = logger.child({ method: 'listLogEvents' });
	try {
		const { page, pageSize, types, model, caseSensitive, bayiId, investorId } =
			parseQuery(req);
		log.debug(
			{ page, pageSize, types, model, caseSensitive },
			'Listing log events',
		);
		const skip = (page - 1) * pageSize;
		const filter: PipelineStage[] =
			types.length > 0 ? [{ $match: { entityType: { $in: types } } }] : [];
		if (model) {
			const escaped = model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			filter.push({
				$match: {
					entityType: LOG_ENTITY_TYPES.ITEM,
					entityKey: caseSensitive
						? model
						: { $regex: `^${escaped}$`, $options: 'i' },
				},
			});
		}

		const parties = await loadPartyDirectory();
		const identity = (event: PartyIdentityEvent) =>
			resolveLogPartyIdentity(event, parties);
		if (bayiId || investorId) {
			const candidates = await LogEvent.find({
				entityType: {
					$in: [
						'bayi',
						'investor',
						'stock_purchase',
						'stock_restock',
						'stock_conversion',
						'finance_entry',
					],
				},
			})
				.select('-tradeSnapshot')
				.lean();
			const ids = candidates
				.filter((event) => {
					const party = identity(event);
					return (
						(!bayiId ||
							party.bayiId === bayiId ||
							party.bayis.some((row) => row.bayiId === bayiId)) &&
						(!investorId || party.investorId === investorId)
					);
				})
				.map((event) => event._id);
			filter.push({ $match: { _id: { $in: ids } } });
		}
		const [groupsPage, totalCount] = await Promise.all([
			LogEvent.aggregate<{
				events: PartyIdentityEvent[];
				latestCreatedAt: Date;
			}>([
				...filter,
				{ $project: { tradeSnapshot: 0 } },
				{ $sort: { createdAt: -1 } },
				{
					$group: {
						_id: GROUP_BY_BATCH_OR_SELF,
						events: { $push: '$$ROOT' },
						latestCreatedAt: { $max: '$createdAt' },
					},
				},
				{ $sort: { latestCreatedAt: -1 } },
				{ $skip: skip },
				{ $limit: pageSize },
			]),
			LogEvent.aggregate<{ total: number }>([
				...filter,
				{ $group: { _id: GROUP_BY_BATCH_OR_SELF } },
				{ $count: 'total' },
			]).then((result) => result[0]?.total ?? 0),
		]);

		const events = groupsPage.flatMap((group) =>
			group.events.map((event) => ({ ...event, ...identity(event) })),
		);
		log.debug(
			{ page, pageSize, total: totalCount, returned: events.length },
			'Log events listed',
		);

		res.status(200).json({
			success: true,
			events,
			total: totalCount,
			page,
			pageSize,
			totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
		});
	} catch (error) {
		handleHttpError(error, res, log);
	}
};
