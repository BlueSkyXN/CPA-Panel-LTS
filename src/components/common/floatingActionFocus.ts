import type { FocusEvent } from 'react';

// 浏览器可能只把多行输入框的光标滚入视口，仍让下沿落在操作栏后面。
export function revealFocusedTextarea({ currentTarget, target }: FocusEvent<HTMLElement>) {
  if (target instanceof HTMLTextAreaElement && currentTarget.contains(target)) {
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
