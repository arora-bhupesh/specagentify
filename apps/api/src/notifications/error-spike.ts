/** S21 error-rate alert: within the last WINDOW, enough calls and enough failures. */
export const SPIKE_WINDOW_MINUTES = 15;
export const SPIKE_MIN_CALLS = 20;
/** A quarter of the calls failed. */
export const SPIKE_MIN_ERROR_RATE = 0.25;

export function isErrorSpike(calls: number, errors: number): boolean {
  return calls >= SPIKE_MIN_CALLS && errors >= calls * SPIKE_MIN_ERROR_RATE;
}
