"use client";

// The demo video, in two forms that share one player:
//  - <WatchDemoButton>: a quiet hero action that opens the video in a modal;
//  - <DemoInline>: the plain player for the /demo page.
// The video is a self-hosted MP4 (Vercel Blob), never loaded until someone
// presses play (preload="none", poster only), and sets no cookies. Captions are
// off by default because the video already carries its own on-screen captions;
// the CC button turns the narration subtitles on.

import { useEffect, useRef, useState } from "react";
import { DEMO, type DemoFormat } from "@/lib/demo";
import { track } from "@/lib/track";
import { CloseIcon, ExternalLinkIcon } from "./app-icons";

// Must match the exit duration of .demo-dialog in globals.css.
const EXIT_MS = 180;

function Player({
  format,
  location,
  autoPlay = false,
  className,
}: {
  format: DemoFormat;
  location: string;
  autoPlay?: boolean;
  className?: string;
}) {
  const fired = useRef({ play: false, complete: false });
  const ref = useRef<HTMLVideoElement>(null);
  const poster = DEMO.posters[format];

  useEffect(() => {
    // The press that opened the dialog counts as the gesture that allows sound.
    if (autoPlay) ref.current?.play().catch(() => {});
  }, [autoPlay]);

  return (
    <video
      ref={ref}
      controls
      playsInline
      preload="none"
      poster={poster.src}
      width={poster.width}
      height={poster.height}
      className={className}
      onPlay={() => {
        if (fired.current.play) return;
        fired.current.play = true;
        track("demo_play", { location, format });
      }}
      onEnded={() => {
        if (fired.current.complete) return;
        fired.current.complete = true;
        track("demo_complete", { location, format });
      }}
    >
      <source src={DEMO.videos[format]} type="video/mp4" />
      <track kind="captions" src={DEMO.captions} srcLang="en" label="English" />
      <p>
        Your browser can't play this video.{" "}
        <a href={DEMO.videos[format]}>Download the demo</a>.
      </p>
    </video>
  );
}

function PlayIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={className}>
      <path d="M4 2.5 L13 8 L4 13.5 Z" fill="currentColor" />
    </svg>
  );
}

// A native <dialog>: focus trap, Esc to close and the backdrop come with it.
// The player only mounts while it is open, so closing stops the download.
function DemoDialog({
  format,
  open,
  location,
  onClose,
}: {
  format: DemoFormat | null;
  open: boolean;
  location: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  const tall = format === "tall";
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: closing on a backdrop press is a pointer convenience; Esc and the Close button cover the keyboard
    <dialog
      ref={ref}
      aria-label={DEMO.title}
      onClose={() => {
        // The sound stops at once, even though the dialog is still fading out.
        ref.current?.querySelector("video")?.pause();
        onClose();
      }}
      onClick={(e) => {
        // A press on the backdrop lands on the <dialog> element itself.
        if (e.target === e.currentTarget) ref.current?.close();
      }}
      className={`demo-dialog m-auto max-h-[94vh] overflow-hidden rounded-md border border-[var(--card-edge)] bg-[var(--card)] p-0 text-ink shadow-[0_24px_70px_-12px_var(--float-shadow)] ${
        tall ? "w-[min(94vw,24rem)]" : "w-[min(94vw,68rem)]"
      }`}
    >
      {format ? (
        <div>
          <div className="flex items-center justify-between gap-4 py-1.5 pr-2 pl-4">
            <span className="slug">The {DEMO.seconds}-second demo</span>
            <span className="flex items-center">
              <a
                href="/demo"
                target="_blank"
                rel="noopener"
                aria-label="Open on its own page"
                title="Open on its own page"
                className="rounded p-2 text-faint transition-colors hover:text-ink"
                // It opens in a new tab, so don't leave the video talking over it.
                onClick={() => ref.current?.querySelector("video")?.pause()}
              >
                <ExternalLinkIcon />
              </a>
              <button
                type="button"
                aria-label="Close"
                title="Close"
                className="rounded p-2 text-faint transition-colors hover:text-ink"
                onClick={() => ref.current?.close()}
              >
                <CloseIcon />
              </button>
            </span>
          </div>
          <Player
            format={format}
            location={location}
            autoPlay
            className={
              tall
                ? "mx-auto block max-h-[80vh] w-auto max-w-full bg-black"
                : "block h-auto w-full bg-black"
            }
          />
        </div>
      ) : null}
    </dialog>
  );
}

// Which cut to show: the 9:16 one for phones, the 16:9 one for everything else.
// A phone is a narrow window (this also covers a narrow desktop window), or a
// touch device whose short side is phone-sized, so a phone turned sideways still
// gets the phone cut. Tablets and desktops get the wide one. Orientation alone
// is not enough: it misses a sideways phone and a desktop window wider than tall.
function demoFormat(): DemoFormat {
  const matches = (query: string) => window.matchMedia(query).matches;
  const touchPhone =
    matches("(pointer: coarse)") &&
    Math.min(screen.width, screen.height) <= 500;
  return matches("(max-width: 639px)") || touchPhone ? "tall" : "wide";
}

// Two pieces of state per trigger: `format` is which file is mounted, `open` is
// whether the dialog is showing. They differ for one beat on close: the player
// stays mounted while the dialog fades out, then unmounts so the download
// stops. The format is chosen at press time (see demoFormat), so the right file
// is the only one that ever loads.
function useDemoDialog(location: string) {
  const [format, setFormat] = useState<DemoFormat | null>(null);
  const [isOpen, setOpen] = useState(false);
  const unmount = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(unmount.current), []);

  const open = () => {
    window.clearTimeout(unmount.current);
    setFormat(demoFormat());
    setOpen(true);
  };
  const dialog = (
    <DemoDialog
      format={format}
      open={isOpen}
      location={location}
      onClose={() => {
        setOpen(false);
        unmount.current = window.setTimeout(
          () => setFormat(null),
          EXIT_MS + 40,
        );
      }}
    />
  );
  return { open, dialog };
}

export function WatchDemoButton({ location }: { location: string }) {
  const { open, dialog } = useDemoDialog(location);
  return (
    <>
      <button
        type="button"
        onClick={open}
        className="pencil-link inline-flex items-center gap-2 text-sm"
        data-track="cta_click"
        data-track-label="watch_demo"
        data-track-location={location}
      >
        <PlayIcon className="h-3 w-3 text-agent" />
        Watch it work
      </button>
      {dialog}
    </>
  );
}

// The /demo page: both files are in the DOM, but CSS shows one, so the page is
// the same on the server and in the browser, and only posters load until play.
export function DemoInline({ location }: { location: string }) {
  return (
    <>
      <div className="hidden sm:block">
        <Player
          format="wide"
          location={location}
          className="block h-auto w-full rounded-md border border-[var(--card-edge)] bg-black"
        />
      </div>
      <div className="sm:hidden">
        <Player
          format="tall"
          location={location}
          className="mx-auto block h-auto w-full max-w-[22rem] rounded-md border border-[var(--card-edge)] bg-black"
        />
      </div>
    </>
  );
}
