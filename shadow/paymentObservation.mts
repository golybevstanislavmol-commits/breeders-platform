// Use only a response accepted by the same strict acquiring decoder that
// controls the ledger. Never expose the raw response, URL or bank identifiers.
export type BankObservation = {
  state: 'declined' | 'expired' | 'reversed' | 'paid' | 'refunded' | 'partial' | 'pending' | 'held' | 'processing';
  orderStatus: number;
  actionCode?: number;
  checkedAt: string;
  refunded: number;
};
type Reply = { orderStatus?: number; actionCode?: number; paymentAmountInfo?: { paymentState?: string; approvedAmount?: number } };
type Result = { state: string; refunded: number };

export function observation(reply: Reply, result: Result): BankObservation | null {
  const { orderStatus, actionCode, paymentAmountInfo: info } = reply;
  if (orderStatus == null || !Number.isSafeInteger(result.refunded) || result.refunded < 0) return null;
  let state: BankObservation['state'];
  switch (result.state) {
    case 'expired':
      if (info?.approvedAmount) return null;
      state = info?.paymentState === 'EXPIRED' ? 'expired' : 'declined';
      break;
    case 'pending':
      state = orderStatus === 1 || info?.approvedAmount || info?.paymentState === 'APPROVED' ? 'held' :
        orderStatus === 5 || info?.paymentState === 'PENDING' ? 'processing' : 'pending';
      break;
    case 'reversed':
      if (info?.approvedAmount) return null;
      state = 'reversed';
      break;
    case 'paid': case 'partial': case 'refunded':
      state = result.state;
      break;
    default: return null;
  }
  return { state, orderStatus, checkedAt: new Date().toISOString(), refunded: result.refunded,
    ...(typeof actionCode === 'number' && Number.isSafeInteger(actionCode) && { actionCode }) };
}
