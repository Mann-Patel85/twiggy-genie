import { ShoppingBag, Trash2 } from 'lucide-react';
import type { CartState } from '../types';

interface CartPanelProps {
  cart: CartState;
  onUpdateQty: (dishId: string, qty: number) => void;
  onClear: () => void;
  onCheckout: () => void;
  placing: boolean;
}

export function CartPanel({ cart, onUpdateQty, onClear, onCheckout, placing }: CartPanelProps) {
  return (
    <div className="card">
      <div className="card-title">
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ShoppingBag size={16} color="#f97316" />
          Live Cart {cart.restaurant_name ? `· ${cart.restaurant_name}` : ''}
        </span>
        {cart.items.length > 0 && (
          <button className="btn" style={{ padding: '4px 8px', fontSize: 11 }} onClick={onClear}>
            <Trash2 size={12} /> Clear
          </button>
        )}
      </div>

      {cart.items.length === 0 ? (
        <div style={{ color: '#9ca3af', fontSize: 13 }}>
          Your cart is empty. Ask Genie to find something delicious!
        </div>
      ) : (
        <>
          <div>
            {cart.items.map((item) => (
              <div key={item.cart_item_id} className="cart-item">
                <div>
                  <div style={{ fontWeight: 500 }}>{item.name}</div>
                  <div style={{ fontSize: 11, color: '#9ca3af' }}>
                    ₹{item.price} · Spice {item.spice_level}/5
                  </div>
                </div>
                <div className="qty-ctrl">
                  <button
                    className="qty-btn"
                    onClick={() => onUpdateQty(item.dish_id, item.quantity - 1)}
                  >
                    -
                  </button>
                  <span style={{ minWidth: 16, textAlign: 'center' }}>{item.quantity}</span>
                  <button
                    className="qty-btn"
                    onClick={() => onUpdateQty(item.dish_id, item.quantity + 1)}
                  >
                    +
                  </button>
                  <span style={{ minWidth: 46, textAlign: 'right', fontWeight: 500 }}>
                    ₹{item.line_total}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: 12, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#9ca3af' }}>
              <span>Subtotal</span>
              <span>₹{cart.subtotal}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#9ca3af' }}>
              <span>Delivery Fee</span>
              <span>{cart.delivery_fee === 0 ? 'FREE' : `₹${cart.delivery_fee}`}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: 15, marginTop: 4 }}>
              <span>Total (ETA ~{cart.eta_minutes}m)</span>
              <span>₹{cart.total}</span>
            </div>
          </div>

          {cart.exceeds_budget && (
            <div className="pill warn" style={{ marginTop: 8, textAlign: 'center' }}>
              Above your default budget
            </div>
          )}
          {cart.requires_high_value_confirm && (
            <div className="pill danger" style={{ marginTop: 8, textAlign: 'center' }}>
              Total &gt; ₹2,000 — requires explicit re-confirmation
            </div>
          )}

          <button
            className="btn btn-primary"
            style={{ width: '100%', justifyContent: 'center', marginTop: 12 }}
            onClick={onCheckout}
            disabled={placing}
          >
            {placing ? 'Placing...' : `Preview & Place Order (₹${cart.total})`}
          </button>
        </>
      )}
    </div>
  );
}
