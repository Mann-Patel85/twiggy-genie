import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Send, Settings, Volume2, VolumeX, LogOut, Sparkles } from 'lucide-react';
import type { CartState, ChatMessage, Order, ToolCallTrace, UserProfile } from './types';
import { ToolTrace } from './components/ToolTrace';
import { CartPanel } from './components/CartPanel';
import { OrderTracker } from './components/OrderTracker';
import { AuthModal } from './components/AuthModal';

const EMPTY_CART: CartState = {
  restaurant_id: null,
  restaurant_name: null,
  items: [],
  subtotal: 0,
  delivery_fee: 0,
  total: 0,
  eta_minutes: 0,
  exceeds_budget: false,
  requires_high_value_confirm: false,
};

const QUICK_PROMPTS = [
  'Order something spicy under ₹300 that arrives in 30 minutes',
  'Make it two',
  'Swap for something less spicy',
  'Yes, place the order',
  'Kuch spicy aur veg mangao (Hinglish)',
  'Repeat my usual order',
];

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('twiggy_token'));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [showProfileModal, setShowProfileModal] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        "Hi! I'm **Genie**, your Twiggy AI food assistant. Tell me what you're craving (in English or Hinglish), and I'll respect your diet, allergens, and budget.",
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [cart, setCart] = useState<CartState>(EMPTY_CART);
  const [orders, setOrders] = useState<Order[]>([]);
  const [placing, setPlacing] = useState(false);
  const [listening, setListening] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  // Load user, cart, orders on token change
  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    const headers = { Authorization: `Bearer ${token}` };
    Promise.all([
      fetch('/api/auth/me', { headers }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/cart', { headers }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/orders', { headers }).then((r) => (r.ok ? r.json() : null)),
    ]).then(([me, c, o]) => {
      if (!me?.user) {
        localStorage.removeItem('twiggy_token');
        setToken(null);
        return;
      }
      setUser(me.user);
      if (c) setCart(c);
      if (o?.orders) setOrders(o.orders);
    });

    // Subscribe to live SSE order updates (G3)
    const es = new EventSource(`/api/orders/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener('order_update', (evt) => {
      try {
        const updated: Order = JSON.parse((evt as MessageEvent).data);
        setOrders((prev) => {
          const exists = prev.some((x) => x.id === updated.id);
          return exists
            ? prev.map((x) => (x.id === updated.id ? updated : x))
            : [updated, ...prev];
        });
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [token]);

  const handleAuthed = (newToken: string, newUser: UserProfile) => {
    localStorage.setItem('twiggy_token', newToken);
    setToken(newToken);
    setUser(newUser);
  };

  const handleLogout = () => {
    localStorage.removeItem('twiggy_token');
    setToken(null);
    setUser(null);
    setCart(EMPTY_CART);
    setOrders([]);
  };

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !token || sending) return;

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', content: trimmed };
    const assistantId = `a_${Date.now()}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      toolCalls: [],
      streaming: true,
    };

    const history = messages
      .filter((m) => m.id !== 'welcome')
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setInput('');
    setSending(true);

    try {
      const resp = await fetch('/api/chat?stream=true', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: trimmed, history, stream: true }),
      });

      const reader = resp.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalReply = '';

      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            const eventLine = frame.split('\n').find((l) => l.startsWith('event: '));
            const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!eventLine || !dataLine) continue;
            const eventType = eventLine.slice(7).trim();
            const payload = JSON.parse(dataLine.slice(6));

            if (eventType === 'tool_end') {
              const trace = payload as ToolCallTrace;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, toolCalls: [...(m.toolCalls ?? []), trace] }
                    : m
                )
              );
            } else if (eventType === 'token') {
              finalReply += payload as string;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content: m.content + (payload as string) } : m
                )
              );
            } else if (eventType === 'cart') {
              setCart(payload as CartState);
            } else if (eventType === 'done') {
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m))
              );
              // Refresh orders in case place_order ran
              fetch('/api/orders', { headers: { Authorization: `Bearer ${token}` } })
                .then((r) => r.json())
                .then((d) => d.orders && setOrders(d.orders));
            } else if (eventType === 'error') {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, content: `Error: ${payload.message}`, streaming: false }
                    : m
                )
              );
            }
          }
        }
      }

      if (ttsEnabled && finalReply && 'speechSynthesis' in window) {
        const utter = new SpeechSynthesisUtterance(finalReply.replace(/\*\*/g, ''));
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: `Request failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
                streaming: false,
              }
            : m
        )
      );
    } finally {
      setSending(false);
    }
  };

  const toggleVoice = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      alert('Speech recognition is not supported in this browser.');
      return;
    }
    const rec = new SpeechRec() as {
      lang: string;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    };
    rec.lang = 'en-IN';
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results[0][0].transcript;
      setInput(transcript);
      sendMessage(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  const handleUpdateQty = async (dishId: string, qty: number) => {
    if (!token) return;
    const res = await fetch('/api/cart/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ dish_id: dishId, quantity: qty, set_quantity: true }),
    });
    if (res.ok) setCart(await res.json());
  };

  const handleClearCart = async () => {
    if (!token) return;
    const res = await fetch('/api/cart', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) setCart(await res.json());
  };

  const handleCheckout = async () => {
    if (!token) return;
    setPlacing(true);
    try {
      const prevRes = await fetch('/api/orders/preview', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const prev = await prevRes.json();
      if (!prevRes.ok) {
        alert(prev.message || prev.error);
        return;
      }
      if (prev.requires_high_value_confirm) {
        const ok = window.confirm(
          `High-value order: Total is ₹${prev.total} (above ₹2,000). Confirm placing this order?`
        );
        if (!ok) return;
      }
      const orderRes = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          confirmation_id: prev.confirmation_id,
          high_value_confirmed: prev.requires_high_value_confirm,
        }),
      });
      const order = await orderRes.json();
      if (!orderRes.ok) {
        alert(order.message || order.error);
        return;
      }
      setCart(EMPTY_CART);
      setOrders((prevOrders) => [order, ...prevOrders]);
    } finally {
      setPlacing(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!token) return;
    const res = await fetch(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const updated: Order = await res.json();
      setOrders((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-badge">T</div>
          <span>Twiggy Genie</span>
          <span className="pill" style={{ fontWeight: 400, color: '#9ca3af' }}>
            MCP-Powered
          </span>
        </div>

        {user && (
          <div className="profile-bar">
            <span className="pill">{user.city}</span>
            <span className="pill success">{user.diet}</span>
            {user.allergens.length > 0 && (
              <span className="pill danger">No: {user.allergens.join(', ')}</span>
            )}
            <span className="pill">Budget: ₹{user.budget}</span>
            <button className="btn" onClick={() => setTtsEnabled((v) => !v)} title="Toggle voice reply">
              {ttsEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
            </button>
            <button className="btn" onClick={() => setShowProfileModal(true)}>
              <Settings size={15} /> Profile
            </button>
            <button className="btn" onClick={handleLogout} title="Log out">
              <LogOut size={15} />
            </button>
          </div>
        )}
      </header>

      <main className="main-grid">
        <section className="chat-pane">
          <div className="messages-scroll" ref={scrollRef}>
            {messages.map((m) => (
              <div key={m.id} className={`msg-row ${m.role}`}>
                {m.role === 'assistant' && <ToolTrace traces={m.toolCalls} />}
                <div className="msg-bubble">
                  {m.content || (m.streaming ? 'Thinking...' : '')}
                </div>
              </div>
            ))}
          </div>

          <div className="quick-chips">
            <Sparkles size={14} color="#f97316" style={{ alignSelf: 'center', flexShrink: 0 }} />
            {QUICK_PROMPTS.map((p) => (
              <button key={p} className="chip" onClick={() => sendMessage(p)} disabled={sending}>
                {p}
              </button>
            ))}
          </div>

          <form
            className="chat-input-bar"
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(input);
            }}
          >
            <button
              type="button"
              className="btn"
              onClick={toggleVoice}
              title="Voice ordering (English / Hinglish)"
            >
              {listening ? <MicOff size={16} color="#ef4444" /> : <Mic size={16} />}
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask Genie in English or Hinglish... e.g. 'spicy veg under ₹300 in 30 mins'"
              disabled={sending}
            />
            <button className="btn btn-primary" type="submit" disabled={sending || !input.trim()}>
              <Send size={15} /> Send
            </button>
          </form>
        </section>

        <aside className="side-pane">
          <CartPanel
            cart={cart}
            onUpdateQty={handleUpdateQty}
            onClear={handleClearCart}
            onCheckout={handleCheckout}
            placing={placing}
          />
          <OrderTracker orders={orders} onCancel={handleCancelOrder} />
        </aside>
      </main>

      {!token && <AuthModal mode="auth" user={null} onAuthed={handleAuthed} />}
      {token && showProfileModal && user && (
        <AuthModal
          mode="profile"
          user={user}
          onClose={() => setShowProfileModal(false)}
          onAuthed={handleAuthed}
        />
      )}
    </div>
  );
}
