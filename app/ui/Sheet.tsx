"use client";

import { useEffect, useId, useRef } from "react";
import { IconX } from "./Icons";

/** A macOS-style sheet: glass panel over a dimmed window. Escape or clicking outside closes it. */
export default function Sheet({
  title,
  subtitle,
  wide,
  onClose,
  onSubmit,
  footer,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  wide?: boolean;
  onClose: () => void;
  onSubmit?: (e: React.FormEvent) => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const inner = (
    <>
      <header className="sheet-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 id={id}>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <IconX size={14} />
        </button>
      </header>
      <div className="sheet-body">{children}</div>
      {footer && <footer className="sheet-foot">{footer}</footer>}
    </>
  );

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {onSubmit ? (
        <form className={`sheet ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby={id} onSubmit={onSubmit}>
          {inner}
        </form>
      ) : (
        <div className={`sheet ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby={id}>
          {inner}
        </div>
      )}
    </div>
  );
}
