// Vela inside the television's own home shell. There the stock launcher's
// Home route is pointed at a host element the shell owns,
// and the shell says where that is, and where Vela's server listens, before it
// loads this bundle. The shell's side is not part of this repository. Nothing else about the screens changes: the host is where
// the home and its pages are built, instead of the page's own body.

export interface Embedding {
  /** A shadow root, or an element: where the home, its pages and the style go. */
  host: Node;
  /** The Vela server on the television itself, as an http origin. */
  origin: string;
}

declare global {
  interface Window {
    __velaEmbed?: Embedding;
    /** Set once Vela runs inside a shell: the shell's key events come through here. */
    __vela?: { key(code: number): boolean };
  }
}

export const embed: Embedding | null = window.__velaEmbed || null;
