/**
 * Building blocks for the Zod schemas in this folder (and the config schema), so each
 * schema reads as a plain list of fields and every rule is written once.
 *
 * Most helpers exist for one reason: error messages. Each field says what it expected
 * and what it got, e.g. `orderType: must be one of BUY, SELL (got "HOLD")`.
 */
import { z } from 'zod';
import { quote } from '../errors/app-error';

/** Describes a received value for an error message without echoing large inputs. */
export const describeValue = (input: unknown): string => {
  if (input === null) return 'null';
  if (Array.isArray(input)) return 'an array';
  if (typeof input === 'string') return quote(input, 20);
  if (typeof input === 'number' && !Number.isFinite(input)) return 'a non-finite number';
  return typeof input === 'object' ? 'an object' : typeof input;
};

/** The parts of a Zod issue that the message helpers below look at. */
interface IssueLike {
  readonly code?: string;
  readonly input?: unknown;
  readonly keys?: readonly string[];
}

/** "is required (...)" when the field is missing, otherwise "must be ... (got ...)". */
export const requiredOr =
  (requirement: string) =>
  (issue: IssueLike): string =>
    issue.input === undefined
      ? `is required (${requirement})`
      : `must be ${requirement} (got ${describeValue(issue.input)})`;

/**
 * An object that rejects unknown fields. The error names the unknown fields AND lists the
 * allowed ones, so a typo such as "markePrice" fails loudly instead of being ignored.
 * `expected` describes the object for when something other than an object is sent.
 */
export const strictFields = <Shape extends z.core.$ZodLooseShape>(
  shape: Shape,
  expected: string,
): ReturnType<typeof z.strictObject<Shape>> => {
  const allowed = Object.keys(shape).join(', ');
  return z.strictObject(shape, {
    error: (issue: IssueLike) =>
      issue.code === 'unrecognized_keys'
        ? `unknown field(s): ${(issue.keys ?? []).join(', ')}; allowed fields: ${allowed}`
        : requiredOr(expected)(issue),
  });
};

/** One of a fixed list of values, e.g. oneOf(['BUY', 'SELL']). */
export const oneOf = <const Values extends readonly [string, ...string[]]>(
  values: Values,
  description = `one of ${values.join(', ')}`,
): z.ZodEnum<{ [V in Values[number]]: V }> => z.enum(values, { error: requiredOr(description) });

export type DigitsIntegerSchema = z.ZodPipe<
  z.ZodPipe<z.ZodString, z.ZodTransform<number, string>>,
  z.ZodNumber
>;

/**
 * An integer written as plain digits, within [min, max]. Rejects forms that Number()
 * would accept ("1e3", "0x10", "2.5", " 5"). Used for query strings and env settings,
 * which always arrive as strings.
 */
export const digitsInteger = (min: number, max: number, message: string): DigitsIntegerSchema =>
  z
    .string({ error: message })
    .regex(/^\d+$/, message)
    .transform(Number)
    .pipe(z.number().min(min, message).max(max, message));
