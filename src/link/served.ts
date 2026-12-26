// Where did this page come from? A Vela server says so in a header, which only a
// second request can read.

export const served: Promise<boolean | null> = /^http/.test(window.location.protocol)
  ? fetch(window.location.pathname, { cache: 'no-store' }).then(
      (r) => r.headers.get('vela') === '1',
      () => null // could not ask
    )
  : Promise.resolve(false);

const HERE = /^(localhost|.*\.localhost|127\.[\d.]+|\[::1\])$/;

/**
 * Is this the television, as far as the address can tell? A page from a Vela
 * server that was not opened on the same computer is. When in doubt it is, since
 * the television must never show the preview's made-up values.
 */
export function fromAfar(): Promise<boolean> {
  if (HERE.test(window.location.hostname) || !/^http/.test(window.location.protocol)) return Promise.resolve(false);
  const slow = new Promise<boolean>((r) => window.setTimeout(() => r(true), 2500));
  return Promise.race([served.then((s) => s !== false), slow]);
}
