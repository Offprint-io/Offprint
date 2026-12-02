import { cookies } from "next/headers";

// Authored in the proof-mark hand: round caps, single stroke weight.
function SunMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className="h-3.5 w-3.5"
      fill="none"
    >
      <circle cx="10" cy="10" r="4" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M 10 1.5 V 3.5 M 10 16.5 V 18.5 M 1.5 10 H 3.5 M 16.5 10 H 18.5 M 4 4 L 5.4 5.4 M 14.6 14.6 L 16 16 M 16 4 L 14.6 5.4 M 5.4 14.6 L 4 16"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function MoonMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className="h-3.5 w-3.5"
      fill="none"
    >
      <path
        d="M 16.5 12.5 A 7 7 0 1 1 7.5 3.5 A 5.5 5.5 0 0 0 16.5 12.5 Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// The print chooser as a switch. The knob position and the active icon are
// pure CSS (light-dark), so they always show the effective print — including
// in auto. Every control is a plain submit button: no JavaScript, which the
// document routes' CSP requires. "Auto" reappears only once an override
// exists.
export async function ThemeSwitch() {
  const cookie = (await cookies()).get("theme")?.value;
  const overridden = cookie === "light" || cookie === "dark";

  return (
    <form action="/theme" method="post" className="flex items-center gap-2.5">
      {overridden ? (
        <button
          type="submit"
          name="theme"
          value="system"
          className="slug mr-1 cursor-pointer hover:text-ink"
        >
          Auto
        </button>
      ) : null}
      <button
        type="submit"
        name="theme"
        value="light"
        aria-label="Light theme"
        title="Light"
        className="theme-icon theme-icon-sun"
      >
        <SunMark />
      </button>
      {/* The track: both buttons cover it fully; CSS keeps only the
          opposite print's button present, so any click inverts. */}
      <div className="theme-switch">
        <button
          type="submit"
          name="theme"
          value="light"
          aria-label="Switch to light theme"
          title="Switch to light theme"
        />
        <button
          type="submit"
          name="theme"
          value="dark"
          aria-label="Switch to dark theme"
          title="Switch to dark theme"
        />
        <span className="theme-switch-knob" aria-hidden="true" />
      </div>
      <button
        type="submit"
        name="theme"
        value="dark"
        aria-label="Dark theme"
        title="Dark"
        className="theme-icon theme-icon-moon"
      >
        <MoonMark />
      </button>
    </form>
  );
}
