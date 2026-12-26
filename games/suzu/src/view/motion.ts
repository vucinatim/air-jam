/** Eases a value towards another at the same pace on any screen. */
export const approach = (
  from: number,
  to: number,
  rate: number,
  dt: number,
): number => to + (from - to) * Math.exp(-rate * dt);

export const approachAngle = (
  from: number,
  to: number,
  rate: number,
  dt: number,
): number => {
  const turn = Math.PI * 2;
  const away = from - to;
  return to + (away - turn * Math.round(away / turn)) * Math.exp(-rate * dt);
};

/** A value on a spring: it overshoots and settles. */
export class Spring {
  value: number;
  speed = 0;
  constructor(
    private readonly rest: number,
    private readonly stiffness: number,
    private readonly damping: number,
  ) {
    this.value = rest;
  }
  kick(speed: number): void {
    this.speed += speed;
  }
  frame(dt: number, target = this.rest): number {
    for (let left = Math.min(dt, 0.1); left > 0; left -= 1 / 240) {
      const step = Math.min(left, 1 / 240);
      this.speed +=
        ((target - this.value) * this.stiffness - this.speed * this.damping) *
        step;
      this.value += this.speed * step;
    }
    return this.value;
  }
}

export const between = (low: number, high: number) =>
  low + Math.random() * (high - low);

export const easeOut = (amount: number) => 1 - (1 - amount) ** 3;
export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
