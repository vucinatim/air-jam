/** Builds a number that two sequences share, as good as only when they are the same. */
export class Hash {
  value = 0x811c9dc5;

  add(value: number): this {
    this.value = Math.imul(this.value ^ value, 0x01000193) >>> 0;
    this.value ^= this.value >>> 15;
    this.value >>>= 0;
    return this;
  }

  text(text: string): this {
    for (let index = 0; index < text.length; index += 1)
      this.add(text.charCodeAt(index));
    return this.add(text.length);
  }
}
