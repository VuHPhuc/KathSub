import React from 'react';

export default function Toast({ toasts }) {
  if (!toasts.length) return null;
  return (
    <div className="toast-container" id="toast-container" role="status">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`toast ${toast.type}`}
          id={`toast-${toast.id}`}
        >
          {toast.message}
        </div>
      ))}
    </div>
  );
}
