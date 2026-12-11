const palette = ['#7d69be', '#27967d', '#d28a3c', '#568bbf', '#c26185', '#819b49'];
export const DEFAULT_REGION_OPACITY = 0.22;
export const DEFAULT_INDEX_EXPRESSION = 'n0 + 0.04 * u^2';
export const isMediumChange = (type) => type === 'boundary' || type === 'gradient';
export const validRegionColor = (value) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
export const regionColor = (element, index) => validRegionColor(element.color) ? element.color : palette[index % palette.length];

const functions = { sqrt: Math.sqrt, abs: Math.abs, sin: Math.sin, cos: Math.cos,
  tan: Math.tan, exp: Math.exp, log: Math.log };
const constants = { pi: Math.PI, e: Math.E };
const operators = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b,
};

export function compileIndexExpression(expression) {
  if (typeof expression !== 'string' || expression.length > 200) {
    throw new Error('Use an index expression of up to 200 characters.');
  }
  const tokens = expression.toLowerCase().replaceAll('−', '-').match(/(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[a-z][a-z0-9]*|[^\s]/g) ?? [];
  let cursor = 0;
  function expect(token) {
    if (tokens[cursor++] !== token) throw new Error(`Expected “${token}” in the index expression.`);
  }
  function primary() {
    const token = tokens[cursor++];
    if (token === '(') {
      const value = binary(1);
      expect(')');
      return value;
    }
    if (Object.hasOwn(functions, token)) {
      expect('(');
      const argument = binary(1);
      expect(')');
      return (scope) => functions[token](argument(scope));
    }
    if (['z', 'u', 'n0'].includes(token)) return (scope) => scope[token];
    if (Object.hasOwn(constants, token)) return () => constants[token];
    if (token && /^\.?\d/.test(token)) return () => Number(token);
    throw new Error(token ? `Unknown term “${token}” in the index expression.` : 'Enter a complete index expression.');
  }
  function signed() {
    const sign = tokens[cursor];
    if (sign === '+' || sign === '-') {
      cursor++;
      const operand = signed();
      return sign === '-' ? (scope) => -operand(scope) : operand;
    }
    const base = primary();
    if (tokens[cursor] !== '^') return base;
    cursor++;
    const exponent = signed();
    return (scope) => base(scope) ** exponent(scope);
  }
  function binary(level) {
    let left = level === 1 ? binary(2) : signed();
    const choices = level === 1 ? ['+', '-'] : ['*', '/'];
    while (choices.includes(tokens[cursor])) {
      const operation = operators[tokens[cursor++]];
      const right = level === 1 ? binary(2) : signed();
      const previous = left;
      left = (scope) => operation(previous(scope), right(scope));
    }
    return left;
  }
  const evaluate = binary(1);
  if (cursor < tokens.length) throw new Error(`Unexpected term “${tokens[cursor]}” in the index expression.`);
  return evaluate;
}

export function axialProfile(element, start, end, upstream) {
  if (element.indexProfile !== 'custom') return [upstream, element.nEnd ?? element.n ?? upstream];
  const evaluate = compileIndexExpression(element.indexExpression);
  return Array.from({ length: 257 }, (_, i) => {
    const u = i / 256;
    const z = start + (end - start) * u;
    const index = evaluate({ z, u, n0: upstream });
    if (!Number.isFinite(index) || index <= 0) {
      throw new Error(`The index must be finite and positive throughout the gradient (z = ${Number(z.toPrecision(6))} mm).`);
    }
    return index;
  });
}

export function indexInGradient(event, z) {
  const { start, end, profile } = event;
  const last = profile.length - 1;
  const position = Math.max(0, Math.min(last, last * (z - start) / (end - start)));
  const i = Math.min(last - 1, Math.floor(position));
  const fraction = position - i;
  return profile[i] * (1 - fraction) + profile[i + 1] * fraction;
}

export function* gradientSamples(event, from, minimumSteps = 1, direction = 1) {
  const steps = Math.max(event.profile.length - 1, minimumSteps);
  const increment = (event.end - event.start) / steps;
  const forward = direction === 1;
  const entry = forward ? event.start : event.end;
  const exit = forward ? event.end : event.start;
  if (!(increment > 0) || (exit - from) * direction <= 0) return;
  const first = Math.max(1, Math.floor((from - entry) * direction / increment) + 1);
  for (let i = first; i <= steps; i++) {
    const z = i === steps ? exit : entry + direction * i * increment;
    if ((z - from) * direction > 0) yield { z, n: indexInGradient(event, z) };
  }
}
