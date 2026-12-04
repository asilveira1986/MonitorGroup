'use client';

import { useLayoutEffect, type RefObject } from 'react';

/**
 * Faz o textarea crescer conforme o texto (inclusive linhas quebradas automaticamente), até o
 * limite do max-height do CSS; passando dele, aparece a barra de rolagem.
 */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    const max = parseFloat(getComputedStyle(el).maxHeight);
    el.style.overflowY = Number.isFinite(max) && el.scrollHeight > max ? 'auto' : 'hidden';
  }, [ref, value]);
}
