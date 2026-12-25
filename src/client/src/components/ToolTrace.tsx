import { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ToolCallTrace } from '../types';

export function ToolTrace({ traces }: { traces?: ToolCallTrace[] }) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  if (!traces || traces.length === 0) return null;

  return (
    <div className="tool-trace-list">
      {traces.map((t, idx) => {
        const isOpen = openIdx === idx;
        return (
          <div key={`${t.name}-${idx}`} className="tool-card">
            <div
              className="tool-card-header"
              onClick={() => setOpenIdx(isOpen ? null : idx)}
              role="button"
              tabIndex={0}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Wrench size={13} color="#f97316" />
                <strong>{t.name}</strong>
                {t.isError ? (
                  <AlertTriangle size={13} color="#ef4444" />
                ) : (
                  <CheckCircle2 size={13} color="#22c55e" />
                )}
              </span>
              <span style={{ color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 4 }}>
                {t.durationMs}ms
                {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </div>
            {isOpen && (
              <pre>
                {JSON.stringify({ args: t.args, result: t.result }, null, 2)}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}
