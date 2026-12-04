import { useEffect, useState } from 'react';

const listeners = new Set<(message: string) => void>();

export function toast(message: string): void {
  listeners.forEach((listener) => listener(message));
}

export function Toaster() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    const listener = (next: string) => {
      setMessage(next);
      window.setTimeout(() => setMessage(''), 3500);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  if (!message) return null;
  return (
    <div
      role="status"
      className="no-print fixed bottom-20 right-4 z-30 rounded-lg bg-sea-900 px-4 py-3 text-sm text-white shadow-lg md:bottom-4"
    >
      {message}
    </div>
  );
}
