import { describe, expect, test } from "bun:test";
import type { Handler } from "../types";
import { introspect } from "./introspect";

describe("Introspect Static Analysis", () => {
	test("should infer query usage", () => {
		const h1: Handler = (c) => {
			c.query("id");
		};
		const h2: Handler = (c) => {
			c.queries("tags");
		};

		expect(introspect([h1])).toMatchObject({ query: true });
		expect(introspect([h2])).toMatchObject({ query: true });
	});

	test("should infer params usage", () => {
		const h: Handler = (c) => {
			c.params("id");
		};
		expect(introspect([h])).toMatchObject({ params: true });
	});

	test("should infer body usage via multiple methods", () => {
		const h1: Handler = (c) => {
			c.req.json();
		};
		const h2: Handler = (c) => {
			c.formData();
		};
		const h3: Handler = (c) => {
			c.urlEncoded();
		};

		expect(introspect([h1])).toMatchObject({ body: true });
		expect(introspect([h2])).toMatchObject({ body: true });
		expect(introspect([h3])).toMatchObject({ body: true });
	});

	test("should infer headers usage", () => {
		const h: Handler = (c) => {
			c.header().get("Authorization");
		};
		expect(introspect([h])).toMatchObject({ headers: true });
	});

	test("should infer valid usage", () => {
		const h: Handler = (c) => {
			//@ts-ignore
			c.valid("body");
		};
		expect(introspect([h])).toMatchObject({ valid: true });
	});

	test("should return false for completely unused properties", () => {
		const h: Handler = (c) => c.text("hello");
		const inf = introspect([h]);

		expect(inf.query).toBe(false);
		expect(inf.params).toBe(false);
		expect(inf.body).toBe(false);
		expect(inf.headers).toBe(false);
		expect(inf.valid).toBe(false);
	});

	test("should accumulate usage across multiple chained handlers", () => {
		const h1: Handler = (c, next) => {
			const _q = c.query("foo");
			return next();
		};
		const h2: Handler = (c) => {
			return c.json({ p: c.params("bar") });
		};

		const inf = introspect([h1, h2]);
		expect(inf.query).toBe(true);
		expect(inf.params).toBe(true);
		expect(inf.body).toBe(false);
		expect(inf.headers).toBe(false);
	});

	test("should safely ignore non-function or empty handlers", () => {
		const inf = introspect([null as any, undefined as any, {} as any]);

		expect(inf.query).toBe(false);
		expect(inf.params).toBe(false);
		expect(inf.body).toBe(false);
	});

	test("should infer usage within deeply nested blocks and callbacks", () => {
		const h: Handler = async (ctx) => {
			// biome-ignore lint/correctness/noConstantCondition: test
						if (true) {
				setTimeout(() => {
					ctx.query("deep");
					[1, 2, 3].forEach((i) => {
						if (i > 1) ctx.header().get("deep-header");
					});
				}, 10);
			}
		};
		const inf = introspect([h]);
		expect(inf.query).toBe(true);
		expect(inf.headers).toBe(true);
		expect(inf.params).toBe(false);
	});

	test("should ignore false positives inside single-line comments", () => {
		const h: Handler = (c) => {
			// Do not use c.query("foo") here
			// c.params("id") is also not used
			c.text("hello");
		};
		expect(introspect([h])).toMatchObject({ query: false, params: false });
	});

	test("should ignore false positives inside multi-line comments", () => {
		const h: Handler = (c) => {
			/*
			 * c.req.json() might be used later
			 * c.formData() is deferred
			 */
			c.text("hello");
		};
		expect(introspect([h])).toMatchObject({ body: false });
	});

	test("should ignore false positives inside string literals", () => {
		const h: Handler = (c) => {
			console.log("I am calling .query( and .valid(");
			const err = "Failed to parse .formData()";
			c.text(err);
		};
		expect(introspect([h])).toMatchObject({
			query: false,
			valid: false,
			body: false,
		});
	});

	test("should infer usage when methods are used in complex expressions", () => {
		const h: Handler = (c) => {
			const id = c.params("id") ?? c.query("fallback_id");
			//@ts-ignore
			const isValid = !!c.valid("body");
			c.json({ id, isValid });
		};
		expect(introspect([h])).toMatchObject({
			params: true,
			query: true,
			valid: true,
		});
	});
});
