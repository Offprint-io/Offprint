"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

// The Halftone Press Field: the page's ground is a live print raster.
// Thousands of whisper-faint halftone dots swell and shrink in slow ink-
// density waves that drift like a sheet feeding through a press. Scroll
// advances the sheet; the cursor presses locally into the field. Behind all
// content (z:-1), pointer-transparent, idle when the tab is hidden, and a
// still raster under prefers-reduced-motion.

const SPACING = 14;
const BASE_R = 1.05;
const ALPHA_LIGHT = 0.055;
const ALPHA_DARK = 0.075;
// Side-rail mask: dots live outside the content column, fading out before
// they reach it. Inner edge clears the widest non-landing sheet (64rem).
const MASK_INNER_PX = 33 * 16;
const MASK_FADE_PX = 96;

export function PressField() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const pathname = usePathname();
  const sides = pathname !== "/";

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    let raf = 0;
    let w = 0;
    let h = 0;
    let cols = 0;
    let rows = 0;
    let phases: Float32Array = new Float32Array(0);
    let ink = "#253031";
    let alpha = ALPHA_LIGHT;
    let mouseX = -9999;
    let mouseY = -9999;
    let scroll = 0;

    const readInk = () => {
      const styles = getComputedStyle(document.documentElement);
      ink = styles.getPropertyValue("--ink").trim() || ink;
      const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      const override = document.documentElement.getAttribute("data-theme");
      const isDark = override ? override === "dark" : dark;
      alpha = isDark ? ALPHA_DARK : ALPHA_LIGHT;
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(w / SPACING) + 1;
      rows = Math.ceil(h / SPACING) + 1;
      phases = new Float32Array(cols * rows);
      for (let i = 0; i < phases.length; i++) phases[i] = Math.random() * 6.28;
    };

    const paint = (tMs: number) => {
      const t = reduced ? 0 : tMs / 1000;
      const feed = scroll * 0.35; // the sheet advances with the reader
      const cx = w / 2;
      // Nothing to draw when the rails have no room (narrow viewports) —
      // keep the loop alive so a resize can bring the rails back.
      if (sides && cx <= MASK_INNER_PX + SPACING) {
        ctx.clearRect(0, 0, w, h);
        if (!reduced) raf = requestAnimationFrame(paint);
        return;
      }
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = ink;
      for (let gy = 0; gy < rows; gy++) {
        const y = gy * SPACING;
        for (let gx = 0; gx < cols; gx++) {
          const x = gx * SPACING;
          let edge = 1;
          if (sides) {
            edge = (Math.abs(x - cx) - MASK_INNER_PX) / MASK_FADE_PX;
            if (edge <= 0) continue;
            edge = Math.min(1, edge);
          }
          ctx.globalAlpha = alpha * edge;
          const fy = y + feed;
          // Two crossed density waves, drifting diagonally like ink bands.
          const a = Math.sin(x * 0.011 + fy * 0.007 - t * 0.55);
          const b = Math.sin(x * 0.004 - fy * 0.0125 + t * 0.38 + 1.7);
          const jitter = phases[gy * cols + gx];
          let n = 0.5 + 0.28 * a + 0.22 * b + 0.05 * Math.sin(t * 0.9 + jitter);

          // The cursor presses into the sheet: dots swell under the hand.
          const dx = x - mouseX;
          const dy = y - mouseY;
          const d2 = dx * dx + dy * dy;
          if (d2 < 19600) {
            n += 0.55 * Math.exp(-d2 / 6200);
          }

          const r = BASE_R * (0.35 + 1.5 * Math.max(0, Math.min(1.35, n)));
          ctx.beginPath();
          ctx.arc(x, y, r, 0, 6.2832);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      if (!reduced) raf = requestAnimationFrame(paint);
    };

    const start = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    readInk();
    resize();
    if (reduced) {
      paint(0); // one still raster; texture without motion
    } else {
      start();
    }

    const onVis = () => {
      if (reduced) return;
      if (document.hidden) stop();
      else start();
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      mouseX = e.clientX;
      mouseY = e.clientY;
    };
    const onLeave = () => {
      mouseX = -9999;
      mouseY = -9999;
    };
    const onScroll = () => {
      scroll = window.scrollY;
      if (reduced) paint(0);
    };
    const onResize = () => {
      resize();
      if (reduced) paint(0);
    };
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");

    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    document.addEventListener("visibilitychange", onVis);
    scheme.addEventListener("change", readInk);

    return () => {
      stop();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("visibilitychange", onVis);
      scheme.removeEventListener("change", readInk);
    };
  }, [sides]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      tabIndex={-1}
      style={{
        position: "fixed",
        inset: 0,
        width: "100vw",
        height: "100vh",
        pointerEvents: "none",
        zIndex: -1,
      }}
    />
  );
}
