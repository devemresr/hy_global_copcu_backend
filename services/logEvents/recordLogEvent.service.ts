import { LogEvent } from '../../models/LogEvent';
import type {
	LogAction,
	LogEntityType,
	FieldChange,
	LogEventData,
} from '../../models/LogEvent';
import logger from '../../util/logger';

const log = logger.child({ service: 'recordLogEvent' });

type RecordLogEventInput = {
	adminId: string;
	adminUsername: string;
	action: LogAction;
	entityType: LogEntityType;
	entityId: string | null;
	entityKey: string;
	bayiId?: string | null;
	bayiName?: string | null;
	bayis?: { bayiId?: string | null; bayiName: string }[];
	investorId?: string | null;
	investorName?: string | null;
	fields: FieldChange[];
	tradeSnapshot?: LogEventData['tradeSnapshot'];
	// Shared across every recordLogEvent call from the same bulk request - see
	// LogEvent model's own comment.
	batchId?: string | null;
	version?: number | null;
};

// Best-effort: the item write already committed by the time this runs, so a
// logging failure shouldn't turn a successful CRUD response into a 500.
export async function recordLogEvent(
	input: RecordLogEventInput,
): Promise<void> {
	try {
		await LogEvent.create(input);
	} catch (error) {
		log.error(
			{
				err: error,
				action: input.action,
				entityKey: input.entityKey,
				adminId: input.adminId,
			},
			'Failed to record log event',
		);
	}
}
