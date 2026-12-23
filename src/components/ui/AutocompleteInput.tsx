import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { filterAutocompleteOptions, normalizeAutocompleteOptions } from './autocompleteOptions';
import { IconChevronDown } from './icons';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';

interface AutocompleteInputProps {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  options: string[] | { value: string; label?: string }[];
  placeholder?: string;
  disabled?: boolean;
  hint?: string;
  error?: string;
  className?: string;
  wrapperClassName?: string;
  wrapperStyle?: React.CSSProperties;
  id?: string;
  rightElement?: ReactNode;
  /**
   * Fires when a value settles: an option was selected, Enter closed the
   * dropdown, or the input lost focus. Pages that mirror the value into the
   * URL (or another heavy side effect) should run it here, not in onChange —
   * a router location change remounts the page and would destroy the input
   * mid-typing otherwise.
   */
  onCommit?: (value: string) => void;
}

export function AutocompleteInput({
  label,
  value,
  onChange,
  options,
  placeholder,
  disabled,
  hint,
  error,
  className = '',
  wrapperClassName = '',
  wrapperStyle,
  id: providedId,
  rightElement,
  onCommit,
}: AutocompleteInputProps) {
  const uid = useId();
  const id = providedId ?? uid;
  const listId = `${uid}-options`;
  const hintId = hint ? `${uid}-hint` : undefined;
  const errorId = error ? `${uid}-error` : undefined;
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  // Only narrow the list while the user is typing; reopening shows every option again.
  const [isTyping, setIsTyping] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputWrapRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // a click on an option blurs the input first; suppress the blur commit so
  // the selection commit is the only one that fires
  const commitScheduledRef = useRef(false);
  const [dropdownStyle, setDropdownStyle] = useState<CSSProperties | null>(null);

  const normalizedOptions = normalizeAutocompleteOptions(options);
  const filteredOptions = filterAutocompleteOptions(normalizedOptions, value, isTyping);
  const showDropdown = isOpen && filteredOptions.length > 0 && !disabled;
  const dropdownReady = showDropdown && dropdownStyle !== null;
  const activeId =
    dropdownReady && filteredOptions[highlightedIndex] ? `${listId}-${highlightedIndex}` : undefined;
  const pageTransitionLayer = usePageTransitionLayer();
  const isCurrentLayer = pageTransitionLayer ? pageTransitionLayer.isCurrentLayer : true;

  const openDropdown = () => {
    setIsTyping(false);
    setHighlightedIndex(normalizedOptions.findIndex((opt) => opt.value === value));
    setIsOpen(true);
  };

  useLayoutEffect(() => {
    if (!activeId) return;
    dropdownRef.current?.children[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeId, highlightedIndex]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (containerRef.current?.contains(target) || dropdownRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useLayoutEffect(() => {
    if (!showDropdown || !inputWrapRef.current) return;
    const updateDropdownStyle = () => {
      if (!inputWrapRef.current) return;
      const rect = inputWrapRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom - 14;
      const opensUp = spaceBelow < 200 && rect.top > spaceBelow;
      setDropdownStyle({
        position: 'fixed',
        ...(opensUp ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
        left: rect.left,
        width: rect.width,
        maxHeight: Math.max(0, Math.min(200, opensUp ? rect.top - 14 : spaceBelow)),
        zIndex: 2010,
      });
    };
    updateDropdownStyle();
    window.addEventListener('resize', updateDropdownStyle);
    window.addEventListener('scroll', updateDropdownStyle, true);

    return () => {
      window.removeEventListener('resize', updateDropdownStyle);
      window.removeEventListener('scroll', updateDropdownStyle, true);
    };
  }, [showDropdown]);

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    onChange(e.target.value);
    setIsTyping(true);
    setIsOpen(true);
    setHighlightedIndex(-1);
  };

  const handleSelect = (selectedValue: string) => {
    // suppress only the blur that immediately follows this selection's
    // pointer interaction; reset it on the next animation frame so a later,
    // legitimate blur commit is never swallowed
    commitScheduledRef.current = true;
    onChange(selectedValue);
    onCommit?.(selectedValue);
    setIsTyping(false);
    setIsOpen(false);
    requestAnimationFrame(() => {
      commitScheduledRef.current = false;
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // 输入法选词期间的方向键、回车和退出键由输入法处理。
    if (disabled || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        openDropdown();
        return;
      }
      setHighlightedIndex((prev) => (prev < filteredOptions.length - 1 ? prev + 1 : prev));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : 0));
    } else if (e.key === 'Enter') {
      if (activeId) {
        e.preventDefault();
        handleSelect(filteredOptions[highlightedIndex].value);
      } else if (isOpen) {
        e.preventDefault();
        setIsOpen(false);
        onCommit?.(value);
      }
    } else if (e.key === 'Escape') {
      if (showDropdown) {
        e.preventDefault();
        e.stopPropagation();
      }
      setIsOpen(false);
    } else if (e.key === 'Tab') {
      setIsOpen(false);
    }
  };

  return (
    <div className={`form-group ${wrapperClassName}`} ref={containerRef} style={wrapperStyle}>
      {label && <label htmlFor={id}>{label}</label>}
      <div style={{ position: 'relative' }} ref={inputWrapRef}>
        <input
          id={id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={dropdownReady}
          aria-controls={dropdownReady ? listId : undefined}
          aria-activedescendant={activeId}
          aria-invalid={!!error}
          aria-describedby={[errorId, hintId].filter(Boolean).join(' ') || undefined}
          className={`input ${className}`.trim()}
          value={value}
          onChange={handleInputChange}
          onFocus={openDropdown}
          onClick={() => !isOpen && openDropdown()}
          onKeyDown={handleKeyDown}
          onBlur={(e: FocusEvent<HTMLInputElement>) => {
            setIsOpen(false);
            if (commitScheduledRef.current) {
              commitScheduledRef.current = false;
              return;
            }
            if (disabled || e.currentTarget.disabled || !isCurrentLayer) {
              return;
            }
            if (
              e.relatedTarget instanceof Element &&
              e.relatedTarget.closest('[data-autocomplete-skip-blur="true"]')
            ) {
              return;
            }
            onCommit?.(value);
          }}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete="off"
          style={{ paddingRight: 32 }}
        />
        <div
          style={{
            position: 'absolute',
            right: 8,
            top: '50%',
            transform: 'translateY(-50%)',
            display: 'flex',
            alignItems: 'center',
            pointerEvents: disabled ? 'none' : 'auto',
            cursor: 'pointer',
            height: '100%',
          }}
          onClick={() => {
            if (disabled) return;
            if (isOpen) setIsOpen(false);
            else openDropdown();
          }}
        >
          {rightElement}
          <IconChevronDown size={16} style={{ opacity: 0.5, marginLeft: 4 }} />
        </div>

        {showDropdown &&
          dropdownStyle &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={dropdownRef}
              id={listId}
              aria-label={label || placeholder}
              className="autocomplete-dropdown"
              role="listbox"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-md)',
                overflowY: 'auto',
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
                ...dropdownStyle,
              }}
            >
              {filteredOptions.map((opt, index) => (
                <div
                  key={`${opt.value}-${index}`}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === highlightedIndex}
                  onMouseDown={(e) => {
                    // keep input focus so the click completes before any blur
                    e.preventDefault();
                    handleSelect(opt.value);
                  }}
                  style={{
                    padding: '8px 12px',
                    cursor: 'pointer',
                    backgroundColor:
                      index === highlightedIndex ? 'var(--bg-tertiary)' : 'transparent',
                    color: 'var(--text-primary)',
                    display: 'flex',
                    flexDirection: 'column',
                    fontSize: '0.9rem',
                  }}
                  onMouseMove={() => setHighlightedIndex(index)}
                >
                  <span style={{ fontWeight: opt.value === value ? 600 : 500 }}>{opt.value}</span>
                  {opt.label && opt.label !== opt.value && (
                    <span style={{ fontSize: '0.85em', color: 'var(--text-secondary)' }}>
                      {opt.label}
                    </span>
                  )}
                </div>
              ))}
            </div>,
            document.body
          )}
      </div>
      {hint && <div id={hintId} className="hint">{hint}</div>}
      {error && <div id={errorId} className="error-box">{error}</div>}
    </div>
  );
}
