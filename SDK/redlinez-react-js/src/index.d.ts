import type { RedlinezOptions, RedlinezUser } from './core';

export type { RedlinezOptions, RedlinezUser, RedlinezMode, RedlinezInstance } from './core';

export interface RedlinezProps extends RedlinezOptions {}

/**
 * Adds the Redlinez feedback overlay to the page. Renders nothing itself.
 * Put it once near the root: `app/layout.tsx` in Next.js, or your root component in React.
 * Values not passed as props are read from env (`NEXT_PUBLIC_REDLINEZ_*`, `REACT_APP_REDLINEZ_*`).
 */
export function Redlinez(props: RedlinezProps): null;
export default Redlinez;

export function resolveRedlinezConfig(props?: RedlinezProps): RedlinezOptions;

/** Open or close the overlay from your own UI. No-ops while feedback is off. */
export const redlinez: { open(): void; close(): void; history(): void; readonly available: boolean };

export type { RedlinezUser as User };
