"use client";

export type DialogVariant = "default" | "danger";

export interface ConfirmDialogOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: DialogVariant;
}

export interface PromptDialogOptions {
  title: string;
  description?: string;
  defaultValue?: string;
  placeholder?: string;
  inputType?: "text" | "number";
  min?: number;
  max?: number;
  step?: string;
  required?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: DialogVariant;
  validate?: (value: string) => string | null;
}

export type DialogRequest =
  | {
      id: number;
      kind: "confirm";
      options: ConfirmDialogOptions;
      resolve: (confirmed: boolean) => void;
    }
  | {
      id: number;
      kind: "prompt";
      options: PromptDialogOptions;
      resolve: (value: string | null) => void;
    };

type DialogListener = (current: DialogRequest | null) => void;

let nextDialogId = 1;
const queue: DialogRequest[] = [];
let listener: DialogListener | null = null;

function notify() {
  if (listener) {
    listener(queue[0] ?? null);
  }
}

export function subscribeToDialogs(fn: DialogListener): () => void {
  listener = fn;
  fn(queue[0] ?? null);
  return () => {
    if (listener === fn) {
      listener = null;
    }
  };
}

export function resolveCurrentDialog(result: boolean | string | null) {
  const current = queue.shift();
  if (current) {
    if (current.kind === "confirm") {
      current.resolve(Boolean(result));
    } else {
      current.resolve(typeof result === "string" ? result : null);
    }
  }
  notify();
}

export function cancelAllDialogs() {
  while (queue.length > 0) {
    const req = queue.shift();
    if (req) {
      if (req.kind === "confirm") {
        req.resolve(false);
      } else {
        req.resolve(null);
      }
    }
  }
  notify();
}

/**
 * Opens a branded confirmation modal and resolves to true (confirmed) or false (cancelled).
 */
export function appConfirm(options: ConfirmDialogOptions): Promise<boolean> {
  if (typeof window === "undefined") {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    queue.push({
      id: nextDialogId++,
      kind: "confirm",
      options,
      resolve,
    });
    notify();
  });
}

/**
 * Opens a branded input prompt modal and resolves to the entered string, or null if cancelled.
 */
export function appPrompt(options: PromptDialogOptions): Promise<string | null> {
  if (typeof window === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise<string | null>((resolve) => {
    queue.push({
      id: nextDialogId++,
      kind: "prompt",
      options,
      resolve,
    });
    notify();
  });
}
