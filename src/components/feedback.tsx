"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type Toast = { id: number; body: ReactNode; undo?: () => void };
type ConfirmOpts = { title: string; body: ReactNode; ok: string; danger?: boolean; /** Label for the second button (default Cancel). */ cancel?: string };
type Confirm = ConfirmOpts & { resolve: (ok: boolean | null) => void };

type Feedback = {
  toast: (body: ReactNode, undo?: () => void) => void;
  /** true = the main button, false = the second button, null = closed with Esc (neither). */
  confirm: (opts: ConfirmOpts) => Promise<boolean | null>;
};

const Ctx = createContext<Feedback | null>(null);

export function useFeedback(): Feedback {
  const v = useContext(Ctx);
  if (!v) throw new Error("useFeedback needs <FeedbackProvider>");
  return v;
}

/** Toasts (with optional Undo) and a single confirm dialog for the whole app. */
export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pending, setPending] = useState<Confirm | null>(null);
  const seq = useRef(0);
  const dlg = useRef<HTMLDialogElement>(null);

  const toast = useCallback((body: ReactNode, undo?: () => void) => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, body, undo }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), undo ? 7000 : 3500);
  }, []);

  const confirm = useCallback<Feedback["confirm"]>(
    (opts) => new Promise<boolean | null>((resolve) => setPending({ ...opts, resolve })),
    [],
  );

  useEffect(() => {
    if (pending && dlg.current && !dlg.current.open) dlg.current.showModal();
  }, [pending]);

  const close = (ok: boolean | null) => {
    pending?.resolve(ok);
    dlg.current?.close();
    setPending(null);
  };

  return (
    <Ctx.Provider value={{ toast, confirm }}>
      {children}
      <dialog ref={dlg} aria-labelledby="confirm-title" onCancel={() => close(null)}>
        {pending && (
          <>
            <div className="dlg-h">
              <h2 id="confirm-title">{pending.title}</h2>
            </div>
            <div className="dlg-b">
              <div>{pending.body}</div>
            </div>
            <div className="dlg-f">
              <button className="btn" type="button" onClick={() => close(false)}>
                {pending.cancel ?? "Cancel"}
              </button>
              <button className={`btn ${pending.danger ? "danger" : "primary"}`} type="button" onClick={() => close(true)} autoFocus>
                {pending.ok}
              </button>
            </div>
          </>
        )}
      </dialog>
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div className="toast" key={t.id}>
            <span>{t.body}</span>
            {t.undo && (
              <button
                type="button"
                onClick={() => {
                  t.undo?.();
                  setToasts((all) => all.filter((x) => x.id !== t.id));
                }}
              >
                Undo
              </button>
            )}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
