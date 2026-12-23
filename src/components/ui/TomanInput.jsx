import { useEffect, useLayoutEffect, useRef } from 'react';
import {
  formatLiveTomanDraft,
  applyTomanBackspace,
  parseTomanInput,
  formatToman,
} from '@/lib/currency';

/**
 * @typedef {{
 *   value?: string | number,
 *   onChange: (val: string) => void,
 *   label?: string,
 *   placeholder?: string,
 *   fieldLabel?: string,
 *   allowEmpty?: boolean,
 *   allowZero?: boolean,
 *   showPreview?: boolean,
 *   disabled?: boolean,
 *   className?: string,
 *   inputClassName?: string,
 *   id?: string,
 *   name?: string,
 *   'aria-label'?: string,
 * }} TomanInputProps
 */

/**
 * فیلد استاندارد ورود مبلغ به تومان با جداسازی سه‌رقمی زنده (مثلاً 2,950,000)،
 * پشتیبانی از ارقام فارسی/عربی/انگلیسی، حفظ دقیق موقعیت کرسر در ویرایش میانی و Backspace روی کاما.
 * مقدار خروجی روی onChange رشته فرمت‌شده (مثلاً "2,950,000") است و هنگام ذخیره با parseTomanInput
 * به عدد صحیح خالص (2950000) تبدیل می‌شود.
 * @param {TomanInputProps} props
 */
export default function TomanInput({
  value,
  onChange,
  label = '',
  placeholder = 'مثلاً 2,950,000',
  fieldLabel = 'مبلغ',
  allowEmpty = true,
  allowZero = true,
  showPreview = false,
  disabled = false,
  className = '',
  inputClassName = '',
  id = undefined,
  name = undefined,
  'aria-label': ariaLabel = undefined,
}) {
  const inputRef = useRef(null);
  const pendingCursorRef = useRef(null);

  const rawString = value == null ? '' : String(value);
  // Display formatted value if numeric or grouped string; preserve invalid user draft only if needed
  const displayValue = (() => {
    if (rawString === '') return '';
    const parsed = parseTomanInput(rawString, { allowEmpty: true, allowZero: true });
    if (parsed.ok && parsed.value != null) {
      return formatLiveTomanDraft(String(parsed.value)).formatted;
    }
    return rawString;
  })();

  useLayoutEffect(() => {
    if (pendingCursorRef.current != null && inputRef.current) {
      const pos = Math.max(0, Math.min(inputRef.current.value.length, pendingCursorRef.current));
      try {
        inputRef.current.setSelectionRange(pos, pos);
      } catch {
        // Ignore on unsupported input types
      }
      pendingCursorRef.current = null;
    }
  });

  useEffect(() => {
    pendingCursorRef.current = null;
  }, [disabled]);

  const handleChange = (e) => {
    const el = e.target;
    const raw = el.value;
    const cursor = el.selectionStart;
    const draft = formatLiveTomanDraft(raw, cursor);
    pendingCursorRef.current = draft.nextCursor;
    onChange(draft.formatted);
  };

  const handleKeyDown = (e) => {
    if (e.key !== 'Backspace') return;
    const el = e.currentTarget;
    const res = applyTomanBackspace(el.value, el.selectionStart, el.selectionEnd);
    if (res) {
      e.preventDefault();
      pendingCursorRef.current = res.nextCursor;
      onChange(res.formatted);
    }
  };

  const parsed = showPreview && rawString !== ''
    ? parseTomanInput(rawString, { allowEmpty, allowZero, fieldLabel: fieldLabel || label || 'مبلغ' })
    : null;

  return (
    <div className={className}>
      {label && (
        <label
          htmlFor={id}
          className="font-mono-tech text-[10px] text-muted-foreground tracking-widest block"
        >
          {label}
        </label>
      )}
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        dir="ltr"
        disabled={disabled}
        aria-label={ariaLabel || label || fieldLabel}
        value={displayValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className={
          inputClassName ||
          `w-full ${label ? 'mt-1.5' : ''} h-11 bg-card/40 border border-border px-3 text-sm font-mono-tech text-ghost focus:border-nova outline-none disabled:opacity-50`
        }
      />
      {showPreview && parsed && (
        <div className={`text-[10px] mt-1 font-mono-tech ${parsed.ok ? 'text-nova' : 'text-sport'}`}>
          {parsed.ok ? `معادل: ${formatToman(parsed.value ?? 0)}` : parsed.error}
        </div>
      )}
    </div>
  );
}
