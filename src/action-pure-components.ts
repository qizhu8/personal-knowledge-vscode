import type { ActionAuthorizationBinding, ActionNativeAdapter } from "./action-runtime.js";
import { exactRunnablePureBuiltin, originalDigest, runnablePureBuiltinSourceHash } from "./domain/action-compiler-validation.js";

// Native implementation identity: deliberately not the historical JavaScript source hash.
export const nativePureEngineIdentity = "pkm.native-pure-components/v1";
const engineDigest = originalDigest({ engine: nativePureEngineIdentity,
  semantics: "bounded-math-v1/strict-json-cast-v1/own-key-lookup-v1" });
const supported = new Set(["core.constant", "core.math-expression", "core.cast", "core.lookup"]);
const builtinCast: Readonly<Record<string, string>> = Object.freeze({
  "core.cast.string-to-float": "number",
});

function containsUnsafeInteger(value: unknown): boolean {
  if (typeof value === "number") return Number.isInteger(value) && !Number.isSafeInteger(value);
  if (Array.isArray(value)) return value.some(containsUnsafeInteger);
  return value !== null && typeof value === "object" && Object.values(value).some(containsUnsafeInteger);
}
type Engine = { run(request: { component: string; inputs: Record<string, unknown>; context: { float_inputs: string[] } }):
  { output: Record<string, unknown> } };

export function supportedPureMathExpression(expression: string): boolean {
  if (!/\bround\b/.test(expression)) return true;
  return /^\s*round\s*\(\s*(?:\{\d+\}|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(?:,\s*[+-]?\d+)?\s*\)\s*$/.test(expression);
}

// A closed interpreter: no source loading, dynamic code generation or ambient authority.
function invalid(): never { throw new Error("Invalid pure component input."); }
type Numeric = { value: number; float: boolean; size: number; depth: number };
const arities: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  log: [1, 2], log10: [1, 1], log2: [1, 1], log1p: [1, 1], sqrt: [1, 1], exp: [1, 1], expm1: [1, 1],
  sin: [1, 1], cos: [1, 1], tan: [1, 1], asin: [1, 1], acos: [1, 1], atan: [1, 1], atan2: [2, 2],
  sinh: [1, 1], cosh: [1, 1], tanh: [1, 1], degrees: [1, 1], radians: [1, 1], ceil: [1, 1], floor: [1, 1],
  trunc: [1, 1], fabs: [1, 1], hypot: [0, 32], fmod: [2, 2], copysign: [2, 2], abs: [1, 1],
  min: [2, 32], max: [2, 32], round: [1, 2],
});
const halfEven = (x: number) => Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x);
function nativeMath(expression: unknown, inputs: Record<string, unknown>, floats: string[]): number {
  if (typeof expression !== "string" || !expression.trim() || expression.length > 1024) invalid();
  let source = expression.replace(/\{([0-9]+)\}/g, (_, digits: string) => {
    const index = Number(digits);
    if (index >= 32 || !Object.hasOwn(inputs, `input_${index}`)) invalid();
    return `_v${index}`;
  }).replace(/\bx\b/g, "*").replaceAll("^", "**");
  source = source.replace(new RegExp(`\\b(${Object.keys(arities).join("|")})\\s+(_v[0-9]+|[0-9]+(?:\\.[0-9]+)?)\\b`, "g"), "$1($2)");
  const tokens: string[] = [];
  const pattern = /\s*(\d+\.\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|\d+|[A-Za-z_][A-Za-z0-9_]*|\*\*|\/\/|[-+*/%(),])/y;
  let offset = 0;
  while (offset < source.length && source.slice(offset).trim()) {
    pattern.lastIndex = offset;
    const match = pattern.exec(source);
    if (!match) invalid();
    tokens.push(match[1]!); offset = pattern.lastIndex;
  }
  let cursor = 0, recursion = 0;
  const take = (token: string) => { if (tokens[cursor++] !== token) invalid(); };
  function result(value: number, float: boolean, size: number, depth: number): Numeric {
    if (!Number.isFinite(value) || Math.abs(value) > 1e100 || size + 1 > 128 || depth > 32) invalid();
    return { value, float, size, depth };
  }
  function call(name: string, args: Numeric[]): Numeric {
    if (!Object.hasOwn(arities, name)) invalid();
    const [low, high] = arities[name]!;
    if (!args.length || args.length < low || args.length > high) invalid();
    const a = args[0]!, b = args[1], x = a.value, y = b?.value ?? 0;
    let value: number, float = true;
    switch (name) {
      case "log": if (x <= 0 || (b && (y <= 0 || y === 1))) invalid(); value = b ? Math.log(x) / Math.log(y) : Math.log(x); break;
      case "degrees": value = x * 180 / Math.PI; break;
      case "radians": value = x * Math.PI / 180; break;
      case "fabs": case "abs": value = Math.abs(x); float = name === "fabs" || a.float; break;
      case "min": case "max": {
        const best = args.reduce((best, item) => (name === "min" ? item.value < best.value : item.value > best.value) ? item : best);
        value = best.value; float = best.float; break;
      }
      case "round":
        if (b?.float) invalid();
        value = b ? halfEven(x * 10 ** y) / 10 ** y : halfEven(x); float = !!b && a.float; break;
      case "fmod": if (y === 0) invalid(); value = x % y; break;
      case "copysign": value = (y < 0 || Object.is(y, -0)) ? -Math.abs(x) : Math.abs(x); break;
      default: {
        // Only own, explicitly allowlisted Math functions are reachable.
        const fn = (Math as unknown as Record<string, (...values: number[]) => number>)[name];
        value = fn!(...args.map(item => item.value));
        float = !["ceil", "floor", "trunc"].includes(name);
      }
    }
    return result(value, float, 3 + args.reduce((sum, item) => sum + item.size, 0), 1 + Math.max(...args.map(item => item.depth)));
  }
  function parse(min = 0): Numeric {
    if (++recursion > 128) invalid();
    const token = tokens[cursor++];
    let left: Numeric;
    if (token === "+" || token === "-") {
      const operand = parse(3);
      left = result(token === "-" ? -operand.value : operand.value, operand.float, operand.size + 2, operand.depth + 1);
    } else if (token === "(") { left = parse(); take(")"); }
    else if (token && /^(?:\d|\.\d)/.test(token)) {
      const float = /[.eE]/.test(token);
      if (!float && token.length > 1 && token.startsWith("0") && /[1-9]/.test(token)) invalid();
      left = result(Number(token), float, 1, 0);
    } else if (token && tokens[cursor] === "(") {
      cursor++;
      const args: Numeric[] = [];
      if (tokens[cursor] !== ")") {
        args.push(parse());
        while (tokens[cursor] === ",") { cursor++; if (tokens[cursor] === ")") break; args.push(parse()); }
      }
      take(")"); left = call(token, args);
    } else {
      if (!token) invalid();
      const constants: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };
      if (Object.hasOwn(constants, token)) left = result(constants[token]!, true, 2, 0);
      else {
        if (!/^_v[0-9]+$/.test(token)) invalid();
        const field = `input_${token.slice(2)}`, value = inputs[field];
        if (!Object.hasOwn(inputs, field) || typeof value !== "number") invalid();
        left = result(value, floats.includes(field), 2, 0);
      }
    }
    while (true) {
      const op = tokens[cursor] ?? "", precedence = op === "+" || op === "-" ? 1
        : ["*", "/", "//", "%"].includes(op) ? 2 : op === "**" ? 4 : 0;
      if (!precedence || precedence < min) break;
      cursor++;
      const right = parse(op === "**" ? 3 : precedence + 1), a = left.value, b = right.value;
      let value: number, float = left.float || right.float;
      if (["/", "//", "%"].includes(op) && b === 0) invalid();
      switch (op) {
        case "+": value = a + b; break;
        case "-": value = a - b; break;
        case "*": value = a * b; break;
        case "/": value = a / b; float = true; break;
        case "//": value = Math.floor(a / b); break;
        case "%": value = a % b; if (value !== 0 && (value < 0) !== (b < 0)) value += b;
          if (value === 0 && float) value = b < 0 ? -0 : 0; break;
        default: if (Math.abs(b) > 100 || (a === 0 && b < 0)) invalid(); value = a ** b; float ||= b < 0;
      }
      left = result(value, float, 2 + left.size + right.size, 1 + Math.max(left.depth, right.depth));
    }
    recursion--; return left;
  }
  const answer = parse();
  if (cursor !== tokens.length) invalid();
  return answer.value;
}

function nativeCast(value: unknown, target: unknown, trim: unknown): unknown {
  if (typeof trim !== "boolean") invalid();
  const source = trim && typeof value === "string" ? value.trim() : value;
  if (target === "string") {
    if (typeof value === "string") return value;
    if (typeof value !== "number") return JSON.stringify(value);
    // Integer/object string casts are excluded by the adapter. Preserve Python's
    // fractional float notation, including padded small exponents.
    let text = String(value);
    if (Math.abs(value) < 1e-4 && value !== 0) text = value.toExponential();
    return text.replace(/e([+-]?)(\d+)$/, (_, sign: string, digits: string) => `e${sign || "+"}${digits.padStart(2, "0")}`);
  }
  if (target === "integer" || target === "number") {
    if (typeof source !== "string" && typeof source !== "number") invalid();
    if (typeof source === "string") {
      const pattern = target === "integer" ? /^-?(?:0|[1-9][0-9]*)$/ : /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
      if (source.length > (target === "integer" ? 20 : 128) || !pattern.test(source)) invalid();
      if (target === "integer") {
        const integer = BigInt(source);
        if (integer < BigInt(Number.MIN_SAFE_INTEGER) || integer > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
      }
    }
    const number = Number(source);
    if (!Number.isFinite(number) || (typeof source === "string" && number === 0 && /[1-9]/.test(source.split(/[eE]/)[0]!))) invalid();
    if (target === "integer" && !Number.isSafeInteger(number)) invalid();
    return number;
  }
  if (target === "boolean") {
    if (typeof source === "boolean") return source;
    if (source === "true" || source === "false") return source === "true";
    invalid();
  }
  if (typeof target !== "string" || !["object", "array", "null"].includes(target)) invalid();
  let parsed = source;
  if (typeof source === "string") {
    if ([...source].length > 65536) invalid();
    parsed = JSON.parse(source);
  }
  if (!(target === "object" ? parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    : target === "array" ? Array.isArray(parsed) : parsed === null)) invalid();
  return parsed;
}
const nativeEngine: Engine = { run({ component, inputs, context }) {
  switch (component) {
    case "core.constant": return { output: { value: inputs.value } };
    case "core.math-expression": return { output: { value: nativeMath(inputs.expression, inputs, context.float_inputs) } };
    case "core.cast": return { output: { value: nativeCast(inputs.value, inputs.target_type, inputs.trim === undefined ? false : inputs.trim) } };
    case "core.lookup": {
      const dictionary = inputs.dictionary;
      if (!dictionary || typeof dictionary !== "object" || Array.isArray(dictionary) || typeof inputs.key !== "string") invalid();
      const present = Object.hasOwn(dictionary, inputs.key);
      if (!present && !Object.hasOwn(inputs, "default")) invalid();
      return { output: { value: present ? (dictionary as Record<string, unknown>)[inputs.key] : inputs.default } };
    }
    default: return invalid();
  }
} };
export function pureComponentAvailable(): boolean { return true; }

export function pureComponentAdapter(key: string, outputContractDigest: string): ActionNativeAdapter | undefined {
  const builtin = key.startsWith("action:") ? key.slice("action:".length) : undefined;
  const component = builtin && Object.hasOwn(builtinCast, builtin) ? "core.cast"
    : key.startsWith("component:") ? key.slice("component:".length) : "";
  if (!supported.has(component) || !pureComponentAvailable()) return undefined;
  const authorized = (binding: ActionAuthorizationBinding) =>
    builtin ? binding.implementation.kind === "builtin" && binding.actionId === builtin
      && exactRunnablePureBuiltin(binding.definition)
      : binding.implementation.kind === "pipeline" && binding.step?.component === component
        && binding.step.implementation === "javascript";
  return {
    id: `${nativePureEngineIdentity}/${builtin ?? component}`, version: 1, outputContractDigest,
    authorizationDigest: builtin ? originalDigest({ engine: engineDigest, source: runnablePureBuiltinSourceHash(builtin) }) : engineDigest,
    authorizeDefinition: authorized, authorizeData: authorized,
    async execute(invocation, context) {
      if (context.signal.aborted) return { status: "unknown" };
      if (component === "core.math-expression" && typeof invocation.inputs.expression === "string"
        && !supportedPureMathExpression(invocation.inputs.expression))
        return { status: "failed", reason: "ACTION_COMPONENT_UNSUPPORTED" };
      if ((component === "core.cast" || component === "core.lookup") && containsUnsafeInteger(invocation.inputs))
        return { status: "failed", reason: "ACTION_COMPONENT_UNSUPPORTED" };
      if (!builtin && component === "core.cast" && invocation.inputs.target_type === "string"
        && (typeof invocation.inputs.value === "number" && Number.isInteger(invocation.inputs.value)
          || invocation.inputs.value !== null && typeof invocation.inputs.value === "object"))
        return { status: "failed", reason: "ACTION_COMPONENT_UNSUPPORTED" };
      if (builtin && invocation.inputs.trim === true && typeof invocation.inputs.value === "string") {
        const value = invocation.inputs.value;
        const pythonTrim = value.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu, "");
        if (value.trim() !== pythonTrim) return { status: "failed", reason: "ACTION_COMPONENT_UNSUPPORTED" };
      }
      try {
        const values: unknown[] = [invocation.inputs];
        while (values.length) {
          const value = values.pop();
          if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value))
            throw new Error("Component integer is outside the JavaScript safe range.");
          if (Array.isArray(value)) for (const child of value) values.push(child);
          else if (value && typeof value === "object")
            for (const child of Object.values(value)) values.push(child);
        }
        const inputs = builtin ? {
          value: invocation.inputs.value, target_type: builtinCast[builtin],
          ...(Object.hasOwn(invocation.inputs, "trim") ? { trim: invocation.inputs.trim } : {}),
        } : invocation.inputs;
        if (inputs.target_type === "integer" && typeof inputs.value === "string") {
          const text = inputs.trim === true ? inputs.value.trim() : inputs.value;
          if (text.length <= 20 && /^-?(?:0|[1-9][0-9]*)$/.test(text)) {
            const integer = BigInt(text);
            if (integer >= -(2n ** 63n) && integer <= 2n ** 63n - 1n
              && (integer < BigInt(Number.MIN_SAFE_INTEGER) || integer > BigInt(Number.MAX_SAFE_INTEGER)))
              return { status: "failed", reason: "ACTION_COMPONENT_UNSUPPORTED" };
          }
        }
        const float_inputs = Object.entries(inputs)
          .filter(([, value]) => typeof value === "number" && !Number.isInteger(value)).map(([key]) => key);
        const result = nativeEngine.run({ component, inputs, context: { float_inputs } });
        if ((component === "core.cast" || component === "core.lookup") && containsUnsafeInteger(result.output))
          return { status: "failed", reason: "ACTION_COMPONENT_UNSUPPORTED" };
        if (builtin === "core.cast.string-to-float" && Object.is(result.output.value, -0))
          return { status: "failed", reason: "ACTION_COMPONENT_UNSUPPORTED" };
        return { status: "succeeded", outputs: result.output };
      } catch {
        return { status: "failed" };
      }
    },
  };
}
