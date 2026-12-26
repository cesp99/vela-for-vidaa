// The text field that currently has the screen, if any. Search registers
// itself while it is open, so a phone can type into it with a real keyboard.

export interface TextField {
  label: string;
  value(): string;
  set(v: string): void;
  submit(): void;
}

let active: TextField | null = null;
const watchers: Array<(f: TextField | null) => void> = [];

export function getField(): TextField | null {
  return active;
}

// Call with a field when it opens, null when it closes, and again whenever its
// value changes on screen.
export function setField(f: TextField | null): void {
  active = f;
  watchers.forEach((w) => w(f));
}

export function onField(cb: (f: TextField | null) => void): void {
  watchers.push(cb);
}
