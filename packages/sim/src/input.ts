/** Per-player input for one tick: a small bitmask. This is all that goes over the network. */
export const IN_LEFT = 1 << 0; // left flipper(s)
export const IN_RIGHT = 1 << 1; // right flipper(s)
export const IN_LAUNCH = 1 << 2; // plunger / launch a ball
export const IN_SPECIAL = 1 << 3; // special device (puncher etc.)

export const MAX_PLAYERS = 4;

/** Inputs for one tick, one int per player slot. */
export type TickInputs = ArrayLike<number>;
