/**
 * Detects trivial handler shapes and returns codegen that constructs a Response
 * directly, bypassing Context method dispatch on the hot path.
 */

export interface InlinedResponse {
	/** Expression that evaluates to a Response (may reference `deps`). */
	code: string;
}

function stripCommentsAndStrings(s: string): string {
	return s
		.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "")
		.replace(/(["'`])(?:(?=(\\?))\2.)*?\1/g, '""');
}

function getContextParamName(fnStr: string): string | null {
	const arrow = fnStr.match(
		/^(?:async\s+)?(?:\(\s*(\w*)\s*\)|(\w+))\s*=>/,
	);
	if (arrow) {
		if (arrow[1] === "") return null;
		return arrow[1] ?? arrow[2] ?? null;
	}

	const fnDecl = fnStr.match(
		/^(?:async\s+)?function\s*\w*\s*\(\s*(\w*)\s*\)/,
	);
	if (fnDecl && fnDecl[1] === "") return null;
	return fnDecl ? fnDecl[1] : null;
}

function getBodyExpression(fnStr: string): string | null {
	const arrowIdx = fnStr.indexOf("=>");
	if (arrowIdx !== -1) {
		const body = fnStr.slice(arrowIdx + 2).trim();
		if (body.startsWith("{")) {
			const cleaned = stripCommentsAndStrings(body);
			const ret = cleaned.match(/return\s+(.+?);?\s*}/s);
			if (!ret) return null;
			// Recover original return expression (comments/strings intact).
			const origRet = body.match(/return\s+([\s\S]+?);?\s*}/);
			return origRet ? origRet[1].trim() : null;
		}
		return body.replace(/;+\s*$/, "");
	}

	const open = fnStr.indexOf("{");
	const close = fnStr.lastIndexOf("}");
	if (open === -1 || close === -1) return null;
	const origBlock = fnStr.slice(open + 1, close);
	const ret = origBlock.match(/return\s+([\s\S]+?);?\s*$/);
	return ret ? ret[1].trim() : null;
}

function isSingleExpressionBody(fnStr: string): boolean {
	const arrowIdx = fnStr.indexOf("=>");
	if (arrowIdx !== -1) {
		const body = fnStr.slice(arrowIdx + 2).trim();
		if (!body.startsWith("{")) return true;
		const inner = body.slice(1, body.lastIndexOf("}")).trim();
		const cleaned = stripCommentsAndStrings(inner);
		return /^return\s+.+;?\s*$/.test(cleaned);
	}

	const open = fnStr.indexOf("{");
	const close = fnStr.lastIndexOf("}");
	if (open === -1 || close === -1) return false;
	const inner = fnStr.slice(open + 1, close).trim();
	const cleaned = stripCommentsAndStrings(inner);
	return /^return\s+.+;?\s*$/.test(cleaned);
}

/** Split top-level comma-separated arguments (respects nesting). */
function splitArgs(args: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let current = "";
	for (let i = 0; i < args.length; i++) {
		const ch = args[i];
		if (ch === "(" || ch === "{" || ch === "[") depth++;
		else if (ch === ")" || ch === "}" || ch === "]") depth--;
		else if (ch === "," && depth === 0) {
			parts.push(current.trim());
			current = "";
			continue;
		}
		current += ch;
	}
	if (current.trim()) parts.push(current.trim());
	return parts;
}

function parseStatus(arg: string | undefined): number | null {
	if (arg === undefined) return 200;
	if (/^\d+$/.test(arg)) return Number(arg);
	return null;
}

function parseStringLiteral(arg: string): string | null {
	const trimmed = arg.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		try {
			// biome-ignore lint/security/noGlobalEval: compile-time literal validation only
			eval(trimmed);
			return trimmed;
		} catch {
			return null;
		}
	}
	return null;
}

function parseObjectLiteral(arg: string): string | null {
	const trimmed = arg.trim();
	if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
	try {
		// biome-ignore lint/security/noGlobalEval: compile-time literal only
		JSON.stringify(eval(`(${trimmed})`));
		return trimmed;
	} catch {
		return null;
	}
}

function emitText(body: string, status: number): string {
	return `new Response(${body}, { status: ${status}, headers: deps.TEXT_PLAIN_HEADERS })`;
}

function emitHtml(body: string, status: number): string {
	return `new Response(${body}, { status: ${status}, headers: deps.TEXT_HTML_HEADERS })`;
}

function emitJson(body: string, status: number): string {
	return `Response.json(${body}, { status: ${status} })`;
}

function emitRedirect(location: string, status: number): string {
	return `new Response(null, { status: ${status}, headers: { Location: ${location} } })`;
}

function parseNumberLiteral(arg: string): string | null {
	const trimmed = arg.trim();
	if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
	return null;
}

function tryInlineLiteralReturn(bodyExpr: string): InlinedResponse | null {
	const str = parseStringLiteral(bodyExpr);
	if (str !== null) return { code: emitText(str, 200) };

	const obj = parseObjectLiteral(bodyExpr);
	if (obj !== null) return { code: emitJson(obj, 200) };

	const num = parseNumberLiteral(bodyExpr);
	if (num !== null) {
		return {
			code: `new Response(String(${num}), { status: 200, headers: deps.TEXT_PLAIN_HEADERS })`,
		};
	}

	return null;
}

function tryInlineContextMethod(
	bodyExpr: string,
	param: string,
): InlinedResponse | null {
	const callRe = new RegExp(
		`^${param}\\.(text|json|html|redirect)\\((.*)\\)$`,
	);
	const match = bodyExpr.match(callRe);
	if (!match) return null;

	const method = match[1];
	const argParts = splitArgs(match[2]);

	switch (method) {
		case "text":
		case "html": {
			if (argParts.length > 2) return null;
			const literal = parseStringLiteral(argParts[0]);
			if (literal === null) return null;
			const status = parseStatus(argParts[1]);
			if (status === null) return null;
			return {
				code:
					method === "text"
						? emitText(literal, status)
						: emitHtml(literal, status),
			};
		}
		case "json": {
			if (argParts.length > 2) return null;
			const literal = parseObjectLiteral(argParts[0]);
			if (literal === null) return null;
			const status = parseStatus(argParts[1]);
			if (status === null) return null;
			return { code: emitJson(literal, status) };
		}
		case "redirect": {
			if (argParts.length > 2) return null;
			const literal = parseStringLiteral(argParts[0]);
			if (literal === null) return null;
			const status =
				argParts[1] !== undefined ? parseStatus(argParts[1]) : 302;
			if (status === null) return null;
			return { code: emitRedirect(literal, status) };
		}
		default:
			return null;
	}
}

/**
 * Attempt to inline a sync terminal handler that only returns a trivial
 * response — either `context.text/json/html/redirect(...)` with literals,
 * or a bare return value like Elysia's `() => "Hello World"`.
 */
export function tryInlineHandler(fn: Function): InlinedResponse | null {
	if (typeof fn !== "function") return null;
	if (fn.length > 1) return null;

	const fnStr = fn.toString();
	if (!isSingleExpressionBody(fnStr)) return null;

	const bodyExpr = getBodyExpression(fnStr);
	if (!bodyExpr) return null;

	const param = getContextParamName(fnStr);
	if (param) {
		const methodInline = tryInlineContextMethod(bodyExpr, param);
		if (methodInline) return methodInline;
	}

	return tryInlineLiteralReturn(bodyExpr);
}
