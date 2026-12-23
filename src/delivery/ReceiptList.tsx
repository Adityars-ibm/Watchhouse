import { ReceiptText } from 'lucide-react'
import type { DeliveryReceipt } from '../../contracts/delivery-v1.ts'
import { Timestamp } from '../ui/Timestamp.tsx'
import { receiptKindLabels } from './validation.ts'

export const actorLabels: Record<'merge_service' | 'owner', string> = {
  merge_service: 'Merge service',
  owner: 'Owner',
}

export function shortSha(sha: string): string {
  return sha.length > 7 ? sha.slice(0, 7) : sha
}

export function ReceiptList({ receipts }: { receipts: DeliveryReceipt[] }) {
  return (
    <section className="delivery-section" aria-label="Delivery receipts">
      <div className="delivery-line spread">
        <h3>
          <ReceiptText aria-hidden="true" />
          Receipts ({receipts.length})
        </h3>
        <span className="muted">
          Trusted merge service &amp; owner audit log
        </span>
      </div>
      {receipts.length === 0 ? (
        <p className="delivery-empty">
          No merge, archive, or rollback receipts recorded yet.
        </p>
      ) : (
        <ul className="delivery-receipts">
          {receipts.map((rcpt) => (
            <li key={rcpt.receiptId} className="delivery-receipt">
              <div className="delivery-line spread">
                <div className="delivery-line">
                  <span className={`delivery-badge delivery-rcpt-${rcpt.kind}`}>
                    {receiptKindLabels[rcpt.kind]}
                  </span>
                  <span className="delivery-role">
                    {actorLabels[rcpt.actor]}
                  </span>
                  <code className="delivery-mono muted">{rcpt.receiptId}</code>
                </div>
                <small className="muted">
                  <Timestamp value={rcpt.recordedAt} />
                </small>
              </div>
              <p>{rcpt.summary}</p>
              <div className="delivery-line muted">
                <span>
                  Candidate:{' '}
                  <code className="delivery-mono" title={rcpt.candidateSha}>
                    {shortSha(rcpt.candidateSha)}
                  </code>
                </span>
                <span>·</span>
                <span>
                  Spec: <code className="delivery-mono">{rcpt.specDigest}</code>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
