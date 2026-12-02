// The ONLY JavaScript a document page can ever ship, and only to signed-in
// readers who hold the comment capability: select text → floating "Comment"
// stamp → composer form → fetch POST to /api/comments, then the page's
// content region is refetched and swapped in place — the comment appears
// with no reload and no scroll jump. Any failure falls back to a native
// form POST (the classic round-trip). Guests and viewers still get a
// zero-script page, and reading/replying never needs JS.
//
// Touch screens get a second way in, since selection handles are fiddly on
// a phone: tap a paragraph (or list item, heading, quote) to pick the whole
// block, then the same stamp opens the composer as a bottom sheet. A long
// block quotes its leading sentences, up to the 2,000-character quote cap.
//
// The doc-route CSP allows exactly this script by hash, plus same-origin
// fetch via connect-src 'self' (proxy.ts) — Next's own runtime stays
// blocked, so the page never hydrates. All listeners are delegated to
// document and elements are looked up fresh, so the swap can replace the
// entire #top region without stranding references. If you edit the script,
// update COMMENT_SELECT_HASH; lib/comment-script.test.ts pins them together.
export const COMMENT_SELECT_JS = `(function () {
  var current = null;
  var posting = false;
  var picked = null;
  var BLOCKS = "p, li, blockquote, h1, h2, h3, h4, h5, h6, pre, td, th, dt, dd";

  function $(id) { return document.getElementById(id); }
  function article() { return document.querySelector("[data-commentable]"); }
  function reduced() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }
  // Floating pieces fade out (globals.css .cmt-leaving) before they hide; a
  // show() mid-fade cancels it.
  function hide(el) {
    if (!el || el.hidden) return;
    if (reduced()) { el.hidden = true; return; }
    if (el.classList.contains("cmt-leaving")) return;
    el.classList.add("cmt-leaving");
    el._cmtFade = setTimeout(function () {
      el.hidden = true;
      el.classList.remove("cmt-leaving");
    }, 140);
  }
  function show(el) {
    clearTimeout(el._cmtFade);
    el.classList.remove("cmt-leaving");
    el.hidden = false;
  }
  function coarse() {
    return !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  }
  function unpick() {
    if (picked) picked.classList.remove("cmt-picked");
    picked = null;
  }
  // Characters of the article's text before node — the same position hint
  // the selection flow sends, so the server can tell repeated passages apart.
  function positionOf(host, node, offset) {
    var before = document.createRange();
    before.selectNodeContents(host);
    before.setEnd(node, offset);
    var total = (host.textContent || "").length || 1;
    return before.toString().length / total;
  }
  // A block's own text: a list item without its nested lists, whitespace
  // collapsed, and cut at a sentence end (else a word) to fit the quote cap.
  function blockText(block) {
    var copy = block.cloneNode(true);
    var nested = copy.querySelectorAll("ul, ol, .comment-card, input");
    for (var i = 0; i < nested.length; i++) nested[i].remove();
    var text = (copy.textContent || "").replace(/\\s+/g, " ").trim();
    if (text.length <= 2000) return text;
    var cut = text.slice(0, 2000);
    var end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    if (end < 200) end = cut.lastIndexOf(" ") - 1;
    return cut.slice(0, end + 1).trim();
  }
  // The article also holds the comment cards, so a selection can land in (or
  // sweep across) a comment's own text. Comments are made on the document,
  // not on other comments: any selection touching a card is ignored.
  function touchesCard(sel, range) {
    var cards = document.querySelectorAll(".comment-card");
    for (var i = 0; i < cards.length; i++) {
      if (
        cards[i].contains(sel.anchorNode) ||
        cards[i].contains(sel.focusNode) ||
        range.intersectsNode(cards[i])
      ) return true;
    }
    return false;
  }
  function placeAt(el, rect) {
    el.style.position = "absolute";
    el.style.top = window.scrollY + rect.bottom + 8 + "px";
    el.style.left =
      window.scrollX +
      Math.max(8, Math.min(rect.left, window.innerWidth - el.offsetWidth - 16)) +
      "px";
  }

  function onSelect(event) {
    var trigger = $("comment-trigger");
    var composer = $("comment-composer");
    var host = article();
    if (!trigger || !composer || !host) return;
    if (composer.contains(event.target) || trigger.contains(event.target)) return;
    setTimeout(function () {
      var sel = window.getSelection();
      if (
        !sel ||
        sel.isCollapsed ||
        sel.rangeCount === 0 ||
        !host.contains(sel.anchorNode) ||
        !host.contains(sel.focusNode)
      ) {
        // A tap leaves a collapsed selection; keep the stamp of a picked
        // paragraph standing.
        if (!picked) hide(trigger);
        return;
      }
      unpick();
      if (touchesCard(sel, sel.getRangeAt(0))) {
        hide(trigger);
        return;
      }
      var text = sel.toString().replace(/\\s+$/, "").replace(/^\\s+/, "");
      if (text.length < 3 || text.length > 2000) {
        hide(trigger);
        return;
      }
      var range = sel.getRangeAt(0);
      current = {
        text: text,
        position: positionOf(host, range.startContainer, range.startOffset),
      };
      show(trigger);
      placeAt(trigger, range.getBoundingClientRect());
    }, 0);
  }

  document.addEventListener("mouseup", onSelect);
  document.addEventListener("touchend", onSelect);

  document.addEventListener("click", function (event) {
    var trigger = $("comment-trigger");
    if (trigger && trigger.contains(event.target)) {
      var composer = $("comment-composer");
      if (!current || !composer) return;
      composer.querySelector("[name=quote]").value = current.text;
      composer.querySelector("[name=position]").value = String(current.position);
      var preview = composer.querySelector("[data-quote-preview]");
      if (preview) {
        preview.textContent =
          current.text.length > 160 ? current.text.slice(0, 160) + "…" : current.text;
      }
      var rect = trigger.getBoundingClientRect();
      hide(trigger);
      show(composer);
      if (coarse()) {
        // A bottom sheet: clear of the reader's thumb and the passage itself.
        composer.removeAttribute("style");
        composer.setAttribute("data-sheet", "");
        fitSheet();
      } else {
        composer.removeAttribute("data-sheet");
        placeAt(composer, { bottom: rect.top - 8, left: rect.left });
      }
      composer.querySelector("[name=body]").focus();
      return;
    }
    var cancel = event.target.closest ? event.target.closest("[data-cancel]") : null;
    if (cancel && $("comment-composer") && $("comment-composer").contains(cancel)) {
      event.preventDefault();
      hide($("comment-composer"));
      current = null;
      unpick();
      return;
    }
    onTap(event);
  });

  // Tap-a-paragraph, touch screens only: the first tap picks a block and
  // stands the stamp under it; a second tap on it, or a tap elsewhere, lets
  // it go. Taps on links, highlights, cards and controls keep their own job,
  // and a tap that closes an open card does only that.
  function onTap(event) {
    if (!coarse()) return;
    var trigger = $("comment-trigger");
    var composer = $("comment-composer");
    var host = article();
    var t = event.target;
    if (!trigger || !composer || !host || !t || !t.closest) return;
    if (!composer.hidden) return;
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    var block = host.contains(t) ? t.closest(BLOCKS) : null;
    var open = document.querySelector("input[name='cmt-open']:checked");
    if (
      !block ||
      !host.contains(block) ||
      block === picked ||
      t.closest("a, button, input, label, textarea, select, summary, mark.cmt, .comment-card") ||
      (open && open.id !== "chk-none")
    ) {
      unpick();
      hide(trigger);
      return;
    }
    var text = blockText(block);
    if (text.length < 3) {
      unpick();
      hide(trigger);
      return;
    }
    unpick();
    picked = block;
    block.classList.add("cmt-picked");
    current = { text: text, position: positionOf(host, block, 0) };
    show(trigger);
    // Under the block when its foot is on screen; under the tap otherwise.
    var rect = block.getBoundingClientRect();
    placeAt(trigger, {
      bottom: rect.bottom < window.innerHeight - 48 ? rect.bottom : event.clientY + 24,
      left: rect.left,
    });
  }

  // Keep the sheet above the on-screen keyboard, which shrinks the visual
  // viewport but not the layout one that position: fixed measures from.
  function fitSheet() {
    var composer = $("comment-composer");
    var vv = window.visualViewport;
    if (!composer || !composer.hasAttribute("data-sheet") || !vv) return;
    var gap = window.innerHeight - vv.height - vv.offsetTop;
    composer.style.bottom = Math.max(0, gap) + "px";
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", fitSheet);
    window.visualViewport.addEventListener("scroll", fitSheet);
  }

  function keysOf(selector, attr) {
    var seen = {};
    var els = document.querySelectorAll(selector);
    for (var i = 0; i < els.length; i++) seen[els[i].getAttribute(attr)] = true;
    return seen;
  }
  // After a swap: the card that was already open stays put (no second
  // fade-in), while highlights and replies that weren't there before fade in.
  function settle(openId, marks, replies) {
    var still = openId ? document.getElementById(openId) : null;
    var card = still && still.checked ? still.nextElementSibling : null;
    if (card && card.classList.contains("comment-card")) {
      card.setAttribute("data-still", "");
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { card.removeAttribute("data-still"); });
      });
    }
    var els = document.querySelectorAll("mark.cmt label[for]");
    for (var i = 0; i < els.length; i++) {
      if (!marks[els[i].getAttribute("for")]) els[i].parentNode.classList.add("cmt-enter");
    }
    els = document.querySelectorAll("[data-cid]");
    for (var j = 0; j < els.length; j++) {
      if (!replies[els[j].getAttribute("data-cid")]) els[j].classList.add("cmt-enter");
    }
  }

  // What the reader is looking at, so a swap can put it back where it was:
  // the open thread's highlight, else the first block on screen. Returns a
  // function that, run after the swap, scrolls by however far it moved.
  function holdPlace() {
    var sx = window.scrollX;
    var sy = window.scrollY;
    var open = document.querySelector("input[name='cmt-open']:checked");
    var host = article();
    var key = null;
    var ref = null;
    if (open && open.id !== "chk-none") {
      ref = document.querySelector("mark.cmt label[for='" + open.id + "']");
      if (ref) key = { label: open.id };
    }
    if (!ref && host) {
      var blocks = host.querySelectorAll(BLOCKS);
      for (var i = 0; i < blocks.length; i++) {
        if (blocks[i].getBoundingClientRect().bottom > 0) {
          ref = blocks[i];
          key = { block: i };
          break;
        }
      }
    }
    var top = ref ? ref.getBoundingClientRect().top : 0;
    return function () {
      var now = null;
      if (key && key.label) {
        now = document.querySelector("mark.cmt label[for='" + key.label + "']");
      } else if (key && article()) {
        now = article().querySelectorAll(BLOCKS)[key.block] || null;
      }
      if (now) {
        var d = now.getBoundingClientRect().top - top;
        if (Math.abs(d) > 1) window.scrollBy(0, d);
      } else if (Math.abs(window.scrollY - sy) > 1) {
        window.scrollTo(sx, sy);
      }
    };
  }

  // Refetch the page at url and swap the #top region in place — no reload,
  // no scroll. Falls back to a hard navigation if the swap target vanishes.
  function swapFromUrl(url, afterSwap) {
    return fetch(url.toString(), {
      headers: { Accept: "text/html" },
      cache: "no-store",
    })
      .then(function (res) { return res.text(); })
      .then(function (html) {
        var fresh = new DOMParser()
          .parseFromString(html, "text/html")
          .getElementById("top");
        var cur = $("top");
        if (!fresh || !cur) { window.location.href = url.toString(); return; }
        var open = document.querySelector("input[name='cmt-open']:checked");
        var marks = keysOf("mark.cmt label[for]", "for");
        var replies = keysOf("[data-cid]", "data-cid");
        var restore = holdPlace();
        cur.replaceWith(fresh);
        restore();
        settle(open && open.id !== "chk-none" ? open.id : null, marks, replies);
        history.replaceState(null, "", url.toString());
        if (afterSwap) afterSwap();
      });
  }

  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!form || posting) return;

    if (form.id === "comment-composer") {
      event.preventDefault();
      posting = true;
      var button = form.querySelector("[type=submit]");
      if (button) button.disabled = true;
      fetch(form.action, {
        method: "POST",
        body: new FormData(form),
        headers: { Accept: "application/json" },
      })
        .then(function (res) {
          if (!res.ok) throw new Error("post failed");
          return res.json();
        })
        .then(function (data) {
          hide(form);
          // No notice param: the line it renders above the matter would
          // shove the page down. The card fading in is the confirmation.
          var url = new URL(window.location.href);
          url.searchParams.set("open", data.comment_id);
          url.hash = "";
          return swapFromUrl(url, function () {
            current = null;
            picked = null;
            posting = false;
            history.replaceState(null, "", url.toString() + "#c-" + data.comment_id);
            var card = document.getElementById("c-" + data.comment_id);
            if (card) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
          });
        })
        .catch(function () {
          posting = false;
          if (button) button.disabled = false;
          form.submit();
        });
      return;
    }

    // Reply, resolve, edit, and delete all stay in place: post, then swap.
    // A thread_id field keeps that thread's card open through the swap;
    // data-leave fades out what the action removes while the post runs.
    if (form.hasAttribute("data-swap-form")) {
      event.preventDefault();
      posting = true;
      var leave = form.getAttribute("data-leave");
      var gone =
        leave === "card" ? form.closest(".comment-card") :
        leave === "comment" ? form.closest(".cmt") : null;
      if (gone) gone.classList.add("cmt-leaving");
      var replyTo = form.hasAttribute("data-reply-form")
        ? form.querySelector("[name=thread_id]").value
        : null;
      fetch(form.action, {
        method: "POST",
        body: new FormData(form),
        headers: { Accept: "application/json" },
      })
        .then(function (res) {
          if (!res.ok) throw new Error("post failed");
          var url = new URL(window.location.href);
          ["open", "commented", "resolved", "edited", "deleted", "reopened", "comment_error"].forEach(
            function (k) { url.searchParams.delete(k); },
          );
          var keep = form.querySelector("[name=thread_id]");
          if (keep && keep.value) url.searchParams.set("open", keep.value);
          url.hash = "";
          return swapFromUrl(url, function () {
            posting = false;
            // Keep the reply box ready for the next line, without scrolling.
            var card = replyTo ? document.getElementById("c-" + replyTo) : null;
            var box = card ? card.querySelector("[data-reply-form] textarea") : null;
            if (box) box.focus({ preventScroll: true });
          });
        })
        .catch(function () {
          posting = false;
          if (gone) gone.classList.remove("cmt-leaving");
          form.submit();
        });
    }
  });

  // Card open-state lives in the radios, not the URL — once the reader
  // opens, switches, or closes a thread, any ?open= (and its notice params)
  // from an earlier post-redirect is stale and would wrongly reopen a card
  // on reload or share. Strip them.
  function clearOpenUrl() {
    var url = new URL(window.location.href);
    var had = window.location.hash !== "";
    ["open", "commented", "resolved", "edited", "deleted", "reopened", "comment_error"].forEach(
      function (k) {
        if (url.searchParams.has(k)) { url.searchParams.delete(k); had = true; }
      },
    );
    url.hash = "";
    if (had) history.replaceState(null, "", url.toString());
  }

  document.addEventListener("click", function (event) {
    var t = event.target;
    if (!t || !t.closest) return;
    // Close (× label) or open/switch (highlight label): the URL's open-state
    // is stale either way.
    if (t.closest("label[for='chk-none']") || t.closest("mark.cmt label")) {
      clearOpenUrl();
    }
    if (
      t.closest(".comment-card") ||
      t.closest("label[for^='chk-']") ||
      t.closest("mark.cmt") ||
      t.closest("input[name='cmt-open']") ||
      t.closest("#comment-composer") ||
      t.closest("#comment-trigger")
    ) return;
    var open = document.querySelector("input[name='cmt-open']:checked");
    var none = document.getElementById("chk-none");
    if (open && none && open !== none) {
      none.checked = true;
      clearOpenUrl();
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
      hide($("comment-composer"));
      hide($("comment-trigger"));
      unpick();
      return;
    }
    // Enter posts from a comment box; Shift+Enter keeps its default newline.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    var t = event.target;
    if (!t || t.tagName !== "TEXTAREA" || !t.form) return;
    var inComment =
      t.form.id === "comment-composer" ||
      !!(t.closest && t.closest(".comment-card"));
    if (!inComment) return;
    event.preventDefault();
    if (t.value.replace(/\\s+/g, "") === "") return;
    t.form.requestSubmit();
  });
})();
`;

// sha256 (base64) of COMMENT_SELECT_JS, for the doc-route CSP. Precomputed so
// proxy.ts stays runtime-agnostic; the unit test recomputes and compares.
export const COMMENT_SELECT_HASH =
  "sha256-wnauFN4BbQW03JEGFnSY3xcnoSDSVjk3jx2VSqnY0IM=";
