"use client";

// "Select all shown" for the recipient table. Checkboxes stay plain form
// inputs, so the page works without this script.
export function SelectAll({ form }: { form: string }) {
  return (
    <input
      type="checkbox"
      aria-label="Select all shown"
      className="size-4 accent-[var(--agent)]"
      onChange={(e) => {
        const root = document.getElementById(form);
        if (!root) return;
        for (const box of root.querySelectorAll<HTMLInputElement>(
          'input[type="checkbox"][name="u"]:not(:disabled)',
        )) {
          box.checked = e.currentTarget.checked;
        }
      }}
    />
  );
}
