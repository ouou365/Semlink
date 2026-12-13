/** Keep active entries in the queue until completion so stopped files can be retried. */
export function runDocumentQueue<T>(
	pending: T[], limit: number, signal: AbortSignal,
	convert: (entry: T) => Promise<void>,
) {
	const active = new Set<T>();
	let finished = false;
	let resolveDone: () => void;
	let rejectDone: (error: unknown) => void;
	let failure: { error: unknown } | undefined;
	const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
	const fill = () => {
		if (finished) return;
		for (const entry of pending) {
			if (failure || signal.aborted || active.size >= limit) break;
			if (active.has(entry)) continue;
			active.add(entry);
			void convert(entry).then(() => {
				active.delete(entry);
				const index = pending.indexOf(entry);
				if (index >= 0) pending.splice(index, 1);
				fill();
			}, error => {
				active.delete(entry);
				if (!signal.aborted) failure = { error };
				fill();
			});
		}
		if (!active.size) {
			finished = true;
			if (failure) rejectDone(failure.error);
			else resolveDone();
		}
	};
	fill();
	return { done, fill };
}
