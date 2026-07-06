import { HttpException } from "../http-exception";
import type { JSONValue } from "../types";

export type RPCErrorCode =
	| "VALIDATION_ERROR"
	| "NOT_FOUND"
	| "UNAUTHORIZED"
	| "INTERNAL_ERROR"
	| (string & {});

function statusForCode(code: string): number {
	switch (code) {
		case "UNAUTHORIZED":
			return 401;
		case "NOT_FOUND":
			return 404;
		case "VALIDATION_ERROR":
			return 400;
		case "FORBIDDEN":
			return 403;
		default:
			return 500;
	}
}

export class RPCError<TData extends JSONValue = JSONValue> extends HttpException<TData> {
	public readonly code: RPCErrorCode;

	constructor(
		code: RPCErrorCode,
		message: string,
		data?: TData,
		statusCode?: number,
	) {
		const status = statusCode ?? statusForCode(code);
		super({
			statusCode: status,
			error: code,
			message,
			data: data ?? undefined,
		});
		this.code = code;
		this.name = "RPCError";
	}

	override getResponse(): Response {
		return new Response(JSON.stringify(this.toJSON()), {
			status: this.statusCode,
			headers: {
				"Content-Type": "application/json; charset=UTF-8",
				...(this.headers as Record<string, string> | undefined),
			},
		});
	}

	toJSON(): {
		ok: false;
		error: { code: string; message: string; data: JSONValue | null };
	} {
		return {
			ok: false,
			error: {
				code: this.code,
				message: this.message,
				data: (this.data ?? null) as JSONValue | null,
			},
		};
	}
}

export function isRPCError(error: unknown): error is RPCError {
	return error instanceof RPCError;
}
