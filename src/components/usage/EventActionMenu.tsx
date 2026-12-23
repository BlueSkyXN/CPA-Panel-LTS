import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { IconChevronDown } from '@/components/ui/icons';
import styles from '@/pages/UsagePage.module.scss';

type Props = {
  label: string;
  children: ReactNode;
  disabled?: boolean;
  testId?: string;
};

export function EventActionMenu({ label, children, disabled, testId }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div
      className={styles.eventMenu}
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
          root.current?.querySelector('button')?.focus();
        }
      }}
    >
      <Button
        variant="secondary"
        size="sm"
        data-testid={testId}
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {label} <IconChevronDown size={14} aria-hidden />
      </Button>
      {open && (
        <div
          id={id}
          className={styles.eventMenuPanel}
          onClick={(event) => {
            if ((event.target as Element).closest('button')) {
              setOpen(false);
              root.current?.querySelector('button')?.focus();
            }
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
