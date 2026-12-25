import { PackageCheck, XCircle } from 'lucide-react';
import type { Order } from '../types';

const STEPS: Order['status'][] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export function OrderTracker({
  orders,
  onCancel,
}: {
  orders: Order[];
  onCancel: (orderId: string) => void;
}) {
  if (orders.length === 0) return null;

  return (
    <div className="card">
      <div className="card-title">
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <PackageCheck size={16} color="#22c55e" />
          Live Order Tracker
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {orders.slice(0, 4).map((o) => {
          const idx = STEPS.indexOf(o.status);
          const canCancel = o.status === 'PLACED' || o.status === 'ACCEPTED' || o.status === 'PREPARING';
          return (
            <div
              key={o.id}
              style={{
                padding: 10,
                background: '#222634',
                borderRadius: 8,
                border: '1px solid #2e3344',
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>{o.restaurant_name}</strong>
                <span className={`pill ${o.status === 'CANCELLED' ? 'danger' : 'success'}`}>
                  {o.status}
                </span>
              </div>
              <div style={{ color: '#9ca3af', marginTop: 2 }}>
                #{o.id} · ₹{o.total} · ETA ~{o.eta_minutes}m
              </div>

              {o.status !== 'CANCELLED' && (
                <div className="status-steps">
                  {STEPS.map((s, sIdx) => (
                    <div
                      key={s}
                      className={`status-step ${sIdx <= idx ? 'active' : ''}`}
                      title={s}
                    >
                      {s.split('_')[0]}
                    </div>
                  ))}
                </div>
              )}

              {canCancel && (
                <button
                  className="btn"
                  style={{ marginTop: 8, padding: '4px 8px', fontSize: 11, color: '#ef4444' }}
                  onClick={() => onCancel(o.id)}
                >
                  <XCircle size={12} /> Cancel Order
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
