import React, { useState } from 'react';
import type { DietType, UserProfile } from '../types';

interface AuthModalProps {
  mode: 'auth' | 'profile';
  user: UserProfile | null;
  onClose?: () => void;
  onAuthed: (token: string, user: UserProfile) => void;
}

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGEN_OPTIONS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];

export function AuthModal({ mode, user, onClose, onAuthed }: AuthModalProps) {
  const [tab, setTab] = useState<'login' | 'signup'>('signup');
  const [email, setEmail] = useState(user?.email ?? '');
  const [password, setPassword] = useState('demo1234');
  const [name, setName] = useState(user?.name ?? 'Aarav');
  const [city, setCity] = useState(user?.city ?? 'Bengaluru');
  const [address, setAddress] = useState(user?.address ?? '');
  const [diet, setDiet] = useState<DietType>(user?.diet ?? 'veg');
  const [allergens, setAllergens] = useState<string[]>(user?.allergens ?? ['peanut']);
  const [budget, setBudget] = useState<number>(user?.budget ?? 500);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'profile' && user) {
        const token = localStorage.getItem('twiggy_token')!;
        const res = await fetch('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ name, city, address: address || undefined, diet, allergens, budget }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onAuthed(token, data.user);
        onClose?.();
      } else if (tab === 'login') {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onAuthed(data.token, data.user);
        onClose?.();
      } else {
        const res = await fetch('/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: email || `user_${Date.now()}@twiggy.in`,
            password,
            name,
            city,
            address: address || undefined,
            diet,
            allergens,
            budget,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onAuthed(data.token, data.user);
        onClose?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <form className="modal" onSubmit={handleSubmit}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3>{mode === 'profile' ? 'Food Profile & Guardrails' : 'Welcome to Twiggy Genie'}</h3>
          {onClose && (
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          )}
        </div>

        {mode === 'auth' && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`btn ${tab === 'signup' ? 'btn-primary' : ''}`}
              onClick={() => setTab('signup')}
            >
              Sign Up
            </button>
            <button
              type="button"
              className={`btn ${tab === 'login' ? 'btn-primary' : ''}`}
              onClick={() => setTab('login')}
            >
              Log In
            </button>
          </div>
        )}

        {(mode === 'auth' && tab === 'login') ? (
          <>
            <div className="form-group">
              <label>Email</label>
              <input value={email} onChange={(e) => setEmail(e.target.value)} required type="email" />
            </div>
            <div className="form-group">
              <label>Password</label>
              <input value={password} onChange={(e) => setPassword(e.target.value)} required type="password" />
            </div>
          </>
        ) : (
          <>
            {mode === 'auth' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="form-group">
                  <label>Email</label>
                  <input
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="aarav@twiggy.in"
                    type="email"
                  />
                </div>
                <div className="form-group">
                  <label>Password</label>
                  <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required />
                </div>
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div className="form-group">
                <label>Name</label>
                <input value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div className="form-group">
                <label>City</label>
                <select value={city} onChange={(e) => setCity(e.target.value)}>
                  {CITIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="form-group">
              <label>Delivery Address (optional)</label>
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Defaults to city center"
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div className="form-group">
                <label>Diet</label>
                <select value={diet} onChange={(e) => setDiet(e.target.value as DietType)}>
                  <option value="veg">Vegetarian</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-Veg</option>
                </select>
              </div>
              <div className="form-group">
                <label>Default Budget (₹)</label>
                <input
                  type="number"
                  value={budget}
                  onChange={(e) => setBudget(Number(e.target.value))}
                  min={50}
                />
              </div>
            </div>
            <div className="form-group">
              <label>Allergens (strictly blocked)</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                {ALLERGEN_OPTIONS.map((a) => (
                  <button
                    key={a}
                    type="button"
                    className={`chip ${allergens.includes(a) ? 'btn-primary' : ''}`}
                    style={allergens.includes(a) ? { color: '#fff', borderColor: '#f97316' } : undefined}
                    onClick={() => toggleAllergen(a)}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {error && <div style={{ color: '#ef4444', fontSize: 13 }}>{error}</div>}
        <button className="btn btn-primary" type="submit" disabled={loading}>
          {loading ? 'Saving...' : mode === 'profile' ? 'Save Profile' : tab === 'login' ? 'Log In' : 'Start Ordering'}
        </button>
      </form>
    </div>
  );
}
