/** Set ONLINE_PAYMENTS_ENABLED=false to run without a live payment gateway. */
export function onlinePaymentsEnabled(): boolean {
  return process.env.ONLINE_PAYMENTS_ENABLED !== 'false';
}
