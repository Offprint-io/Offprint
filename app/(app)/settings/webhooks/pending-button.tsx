"use client";

import { useFormStatus } from "react-dom";

// A submit button that disables itself while its form's action runs, so a
// double click can't send the action twice.
export function PendingButton({
  className,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={className}
      disabled={pending || rest.disabled}
      aria-busy={pending}
      {...rest}
    >
      {children}
    </button>
  );
}
