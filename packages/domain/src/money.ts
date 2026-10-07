import Decimal from "decimal.js-light";

/**
 * Decimal-safe money. Amounts never pass through JS floating point:
 * they are parsed from and serialized to strings, and all arithmetic uses decimal.js.
 */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
type Dec = InstanceType<typeof D>;

/** Minor-unit digits per currency. Extend when a new currency is enabled. */
const CURRENCY_SCALE: Record<string, number> = { INR: 2, AED: 2, USD: 2 };

const AMOUNT_PATTERN = /^-?\d{1,16}(\.\d{1,8})?$/;

export class MoneyError extends Error {}

export class Money {
  private constructor(
    private readonly value: Dec,
    readonly currency: string,
  ) {}

  static of(amount: string | number, currency: string): Money {
    const scale = Money.scaleOf(currency);
    if (typeof amount === "number") {
      if (!Number.isInteger(amount)) {
        throw new MoneyError("Pass fractional amounts as strings to avoid floating-point errors");
      }
      return new Money(new D(amount), currency).round(scale);
    }
    const trimmed = amount.trim();
    if (!AMOUNT_PATTERN.test(trimmed)) throw new MoneyError(`Invalid money amount: "${amount}"`);
    return new Money(new D(trimmed), currency);
  }

  static zero(currency: string): Money {
    return Money.of(0, currency);
  }

  static sum(items: readonly Money[], currency: string): Money {
    return items.reduce((acc, m) => acc.add(m), Money.zero(currency));
  }

  static scaleOf(currency: string): number {
    const scale = CURRENCY_SCALE[currency];
    if (scale === undefined) throw new MoneyError(`Unsupported currency: ${currency}`);
    return scale;
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.value.plus(other.value), this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.value.minus(other.value), this.currency);
  }

  /** Multiply by a decimal factor given as a string (e.g. quantity or a tax rate "0.09"). */
  multiply(factor: string | number): Money {
    return new Money(this.value.times(new D(factor)), this.currency);
  }

  negate(): Money {
    return new Money(this.value.negated(), this.currency);
  }

  /** Round half-up to the currency's minor unit (or a custom scale). */
  round(scale = Money.scaleOf(this.currency)): Money {
    return new Money(this.value.toDecimalPlaces(scale, D.ROUND_HALF_UP), this.currency);
  }

  /**
   * Split into parts proportional to `ratios`, rounded to the minor unit, with the remainder
   * distributed so the parts always sum exactly to the original amount.
   */
  allocate(ratios: readonly (string | number)[]): Money[] {
    if (ratios.length === 0) throw new MoneyError("allocate() needs at least one ratio");
    const scale = Money.scaleOf(this.currency);
    const weights = ratios.map((r) => new D(r));
    if (weights.some((w) => w.isNegative())) throw new MoneyError("Ratios must be non-negative");
    const total = weights.reduce((a, b) => a.plus(b), new D(0));
    if (total.isZero()) throw new MoneyError("Ratios must not all be zero");

    const rounded = this.round();
    const unit = new D(1).dividedBy(new D(10).toPower(scale));
    const parts = weights.map((w) =>
      rounded.value.times(w).dividedBy(total).toDecimalPlaces(scale, D.ROUND_DOWN),
    );
    let remainder = rounded.value.minus(parts.reduce((a, b) => a.plus(b), new D(0)));
    const step = remainder.isNegative() ? unit.negated() : unit;
    for (let i = 0; !remainder.isZero() && i < parts.length * 2; i = (i + 1) % parts.length) {
      if (!weights[i]!.isZero()) {
        parts[i] = parts[i]!.plus(step);
        remainder = remainder.minus(step);
      }
    }
    return parts.map((p) => new Money(p, this.currency));
  }

  isZero(): boolean {
    return this.value.isZero();
  }

  isNegative(): boolean {
    return this.value.isNegative();
  }

  compare(other: Money): -1 | 0 | 1 {
    this.assertSameCurrency(other);
    return this.value.comparedTo(other.value) as -1 | 0 | 1;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.value.equals(other.value);
  }

  /** Fixed-point string at the currency's scale — the wire and database format. */
  toString(): string {
    return this.value.toFixed(Money.scaleOf(this.currency));
  }

  toJSON(): { amount: string; currency: string } {
    return { amount: this.toString(), currency: this.currency };
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) {
      throw new MoneyError(`Currency mismatch: ${this.currency} vs ${other.currency}`);
    }
  }
}
