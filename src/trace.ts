/**
 * Portions of this file are based on Elysia (src/trace.ts)
 * Copyright (c) 2022 saltyAom
 * Licensed under the MIT License (https://github.com/elysiajs/elysia/blob/main/src/trace.ts)
 */
import type { Context } from "./context";
import { SERVEX_REQUEST_ID } from "./utils";

export type TraceEvent =
	| "request"
	| "beforeHandle"
	| "handle"
	| "afterHandle"
	| "error"
	| "response";

export type TraceStream = {
	id: string | number;
	event: TraceEvent;
	type: "begin" | "end";
	begin: number;
	name?: string;
	total?: number;
};

type TraceEndDetail = {
	/**
	 * Timestamp of a function after it's executed since the server start
	 */
	end: TraceProcess<"end">;
	/**
	 * Error that was thrown in the lifecycle
	 */
	error: Error | null;
	/**
	 * Elapsed time of the lifecycle
	 */
	elapsed: number;
};

export type TraceProcess<
	Type extends "begin" | "end" = "begin" | "end",
	WithChildren extends boolean = true,
> = Type extends "begin"
	? {
			/**
			 * Function name
			 */
			name: string;
			/**
			 * Timestamp of a function is called since the server start
			 */
			begin: number;
			/**
			 * Timestamp of a function after it's executed since the server start
			 */
			end: Promise<number>;
			/**
			 * Error that was thrown in the lifecycle
			 */
			error: Promise<Error | null>;
			/**
			 * Listener to intercept the end of the lifecycle
			 *
			 * If you want to mutate the context, you must do it in this function
			 * as there's a lock mechanism to ensure the context is mutate successfully
			 */
			onStop(
				/**
				 * A callback function that will be called when the function ends
				 *
				 * If you want to mutate the context, you must do it in this function
				 * as there's a lock mechanism to ensure the context is mutate successfully
				 */
				callback?: (detail: TraceEndDetail) => unknown,
			): Promise<void>;
		} & (WithChildren extends true
			? {
					/**
					 * total number of lifecycle's children and
					 * total number of `onEvent` will be called
					 * if there were no early exists or error thrown
					 */
					total: number;
					/**
					 * Listener to intercept each child lifecycle
					 */
					onEvent(
						/**
						 * Callback function that will be called for when each child start
						 */
						callback?: (process: TraceProcess<"begin", false>) => unknown,
					): Promise<void>;
				}
			: {
					/**
					 * Index of the child event
					 */
					index: number;
				})
	: number;

export type TraceListener = (
	callback?: (process: TraceProcess<"begin">) => unknown,
) => Promise<TraceProcess<"begin">>;

export type TraceHandler<C = Context> = (lifecycle: {
		id: string | number;
		context: C;
		set: C extends Context ? C["set"] : never;
		time: number;
		response: unknown;
		onRequest: TraceListener;
		onBeforeHandle: TraceListener;
		onHandle: TraceListener;
		onAfterHandle: TraceListener;
		onError: TraceListener;
		onResponse: TraceListener;
	}) => unknown;

export type TraceResolverProcess = (process: TraceStream) => {
	resolveChild: ((process: TraceStream) => (error?: Error | null) => void)[];
	resolve: (error?: Error | null) => void;
};

export type TraceResolver = {
	request: TraceResolverProcess;
	beforeHandle: TraceResolverProcess;
	handle: TraceResolverProcess;
	afterHandle: TraceResolverProcess;
	error: TraceResolverProcess;
	response: TraceResolverProcess;
};

const createProcess = () => {
	const { promise, resolve } = Promise.withResolvers<TraceProcess>();
	const { promise: end, resolve: resolveEnd } = Promise.withResolvers<number>();
	const { promise: error, resolve: resolveError } =
		Promise.withResolvers<Error | null>();

	const callbacks = <Function[]>[];
	const callbacksEnd = <Function[]>[];

	return [
		(callback?: Function) => {
			if (callback) callbacks.push(callback);

			return promise;
		},
		(process: TraceStream) => {
			const processes = <((callback?: Function) => Promise<void>)[]>[];
			const resolvers = <((process: TraceStream) => () => void)[]>[];

			// When error is return but not thrown
			let groupError: Error | null = null;

			for (let i = 0; i < (process.total ?? 0); i++) {
				const { promise, resolve } = Promise.withResolvers<void>();
				const { promise: end, resolve: resolveEnd } =
					Promise.withResolvers<number>();
				const { promise: error, resolve: resolveError } =
					Promise.withResolvers<Error | null>();

				const callbacks = <Function[]>[];
				const callbacksEnd = <Function[]>[];

				processes.push((callback?: Function) => {
					if (callback) callbacks.push(callback);

					return promise;
				});

				resolvers.push((process: TraceStream) => {
					const result = {
						...process,
						end,
						error,
						index: i,
						onStop(callback?: Function) {
							if (callback) callbacksEnd.push(callback);

							return end;
						},
					} as any;

					resolve(result);
					for (let i = 0; i < callbacks.length; i++) callbacks[i](result);

					return (error: Error | null = null) => {
						const end = performance.now();

						// Catch return error
						if (error) groupError = error;

						const detail = {
							end,
							error,
							get elapsed() {
								return end - process.begin;
							},
						};

						for (let i = 0; i < callbacksEnd.length; i++)
							callbacksEnd[i](detail);

						resolveEnd(end);
						resolveError(error);
					};
				});
			}

			const result = {
				...process,
				end,
				error,
				onEvent(callback?: Function) {
					for (let i = 0; i < processes.length; i++) processes[i](callback);
				},
				onStop(callback?: Function) {
					if (callback) callbacksEnd.push(callback);

					return end;
				},
			} as any;

			resolve(result);
			for (let i = 0; i < callbacks.length; i++) callbacks[i](result);

			return {
				resolveChild: resolvers,
				resolve(error: Error | null = null) {
					const end = performance.now();

					// If error is return, parent group will not catch an error
					// but the child group will catch the error
					if (!error && groupError) error = groupError;

					const detail = {
						end,
						error,
						get elapsed() {
							return end - process.begin;
						},
					};

					for (let i = 0; i < callbacksEnd.length; i++)
						callbacksEnd[i](detail);

					resolveEnd(end);
					resolveError(error);
				},
			};
		},
	] as const;
};

export const createTracer = (traceListener: TraceHandler) => {
	return (context: Context) => {
		const [onRequest, resolveRequest] = createProcess();
		const [onBeforeHandle, resolveBeforeHandle] = createProcess();
		const [onHandle, resolveHandle] = createProcess();
		const [onAfterHandle, resolveAfterHandle] = createProcess();
		const [onError, resolveError] = createProcess();
		const [onResponse, resolveResponse] = createProcess();

		traceListener({
			// @ts-ignore
			id: context[SERVEX_REQUEST_ID] || 0,
			context,
			set: context.set,
			// @ts-ignore
			onRequest,
			// @ts-ignore
			onBeforeHandle,
			// @ts-ignore
			onHandle,
			// @ts-ignore
			onAfterHandle,
			// @ts-ignore
			onError,
			// @ts-ignore
			onResponse,
			time: Date.now(),
		});

		// ? This is pass to compiler/fetch runner
		return {
			request: resolveRequest,
			beforeHandle: resolveBeforeHandle,
			handle: resolveHandle,
			afterHandle: resolveAfterHandle,
			error: resolveError,
			response: resolveResponse,
		};
	};
};
export function executeTracePhase<T>(
	tracers: TraceResolver[],
	phaseName: keyof TraceResolver,
	hooksArray: Function[],
	runner: (hook: any, index: number) => Promise<T> | T,
	contextId: string | number,
): Promise<T | undefined> | T | undefined {
	if (tracers.length === 0) {
		// Fast path if no tracers
		return (async () => {
			for (let i = 0; i < hooksArray.length; i++) {
				const r = await runner(hooksArray[i], i);
				if (r !== undefined) return r;
			}
		})();
	}

	// Traced path
	const begin = performance.now();
	const phaseResolvers = tracers.map((t) =>
		t[phaseName]({
			id: contextId,
			event: phaseName,
			type: "begin",
			begin,
			total: hooksArray.length,
		}),
	);

	if (hooksArray.length === 0) {
		for (const pr of phaseResolvers) pr.resolve(null);
		return undefined;
	}

	return (async () => {
		try {
			for (let i = 0; i < hooksArray.length; i++) {
				const childBegin = performance.now();
				const childResolvers = phaseResolvers.map((pr) =>
					pr.resolveChild[i]({
						id: contextId,
						event: phaseName,
						type: "begin",
						begin: childBegin,
						name: hooksArray[i].name || `anonymous_${i}`,
					}),
				);

				try {
					const r = await runner(hooksArray[i], i);
					for (const cr of childResolvers) cr(null);
					if (r !== undefined) {
						for (const pr of phaseResolvers) pr.resolve(null);
						return r;
					}
				} catch (err) {
					for (const cr of childResolvers)
						cr(err instanceof Error ? err : new Error(String(err)));
					throw err;
				}
			}
			for (const pr of phaseResolvers) pr.resolve(null);
		} catch (err) {
			for (const pr of phaseResolvers)
				pr.resolve(err instanceof Error ? err : new Error(String(err)));
			throw err;
		}
	})();
}

export async function executeTracePhaseSingle<T>(
	tracers: TraceResolver[],
	phaseName: keyof TraceResolver,
	runner: () => Promise<T> | T,
	contextId: string | number,
): Promise<T> {
	if (tracers.length === 0) {
		return runner();
	}
	const begin = performance.now();
	const phaseResolvers = tracers.map((t) =>
		t[phaseName]({
			id: contextId,
			event: phaseName,
			type: "begin",
			begin,
			total: 0,
		}),
	);

	try {
		const r = await runner();
		for (const pr of phaseResolvers) pr.resolve(null);
		return r;
	} catch (err) {
		const e = err instanceof Error ? err : new Error(String(err));
		for (const pr of phaseResolvers) pr.resolve(e);
		throw err;
	}
}
