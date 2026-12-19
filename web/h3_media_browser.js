import { api } from "../../scripts/api.js";

// A thumbnail grid for choosing clips: the Timeline's "+ add" menu.
// Each tile is an <img> of /obvpm/h3/thumb (one JPEG per clip, made
// server-side and kept in <base_folder>/.thumbs), set only once the tile
// scrolls into view, so a big project folder costs nothing until it is
// looked at. Hovering a tile plays the clip itself; only one plays at a
// time. A tile's 🗑 (or Delete) removes the video with its sidecar,
// conditioning cache and thumbnail.

const HOVER_MS = 300;
// folders whose orphaned thumbnails were pruned since the page loaded
const pruned = new Set();

async function post(route, body) {
    const r = await api.fetchApi(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || r.statusText);
    return data;
}

function seconds(s) {
    return s >= 60
        ? Math.floor(s / 60) + ":" + (s % 60).toFixed(1).padStart(4, "0")
        : s.toFixed(1) + " s";
}

/**
 * Open the browser over `clips` (output-relative paths under `folder`).
 *
 * folder        the Timeline's base_folder: where .thumbs lives
 * emptyText     shown instead of "no clips in scope" when `clips` is empty
 * refresh()     resolves to a fresh list, which replaces the shown one
 * onPick(clip)  a click (or Enter); shift keeps the browser open
 * inUse(clip)   how many timeline entries use it, for the delete warning
 * onDeleted(clip)  after a clip's files are gone
 * palette       themePalette()
 * videoURL      clip -> playable URL
 * sidecarMeta   clip -> the mctx header, null without one (may throw)
 * metaTitle     header -> tooltip text for the mctx badge
 */
export function openMediaBrowser({ title, folder, clips, emptyText, refresh,
                                   onPick, inUse, onDeleted, palette: PAL,
                                   videoURL, sidecarMeta, metaTitle }) {
    const BG = (typeof LiteGraph !== "undefined"
        && LiteGraph.NODE_DEFAULT_BGCOLOR) || PAL.rest;
    const FG = (typeof LiteGraph !== "undefined"
        && LiteGraph.NODE_TEXT_COLOR) || PAL.text;
    // Part of every thumbnail URL. The page keeps an image cache of its
    // own that never asks the server again, so a take re-saved under its
    // name would keep its old picture: a new value per open (and per
    // clear) makes the browser revalidate instead -- a cheap 304.
    let stamp = Date.now();
    const thumbURL = (clip) => api.apiURL(
        "/obvpm/h3/thumb?clip=" + encodeURIComponent(clip)
        + "&folder=" + encodeURIComponent(folder) + "&t=" + stamp);

    const overlay = document.createElement("div");
    Object.assign(overlay.style, {
        position: "fixed", inset: "0", zIndex: "10000",
        background: "rgba(0,0,0,0.5)", display: "flex",
        alignItems: "center", justifyContent: "center",
        font: "12px sans-serif",
    });
    const panel = document.createElement("div");
    Object.assign(panel.style, {
        position: "relative",
        background: BG, color: FG,
        border: "1px solid " + PAL.edge, borderRadius: "8px",
        boxShadow: "0 12px 40px rgba(0,0,0,0.45)",
        width: "min(960px, 94vw)", height: "min(720px, 86vh)",
        padding: "12px 14px", boxSizing: "border-box",
        display: "flex", flexDirection: "column", gap: "8px",
    });

    const mkBtn = (label, tip) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.title = tip;
        Object.assign(b.style, {
            background: PAL.rest, color: PAL.text,
            border: "1px solid " + PAL.edge, borderRadius: "4px",
            padding: "2px 8px", cursor: "pointer", whiteSpace: "nowrap",
            font: "12px/18px sans-serif",
        });
        return b;
    };

    const head = document.createElement("div");
    Object.assign(head.style, { display: "flex", alignItems: "center",
                                gap: "10px" });
    const h = document.createElement("div");
    h.textContent = title;
    Object.assign(h.style, { fontSize: "15px", fontWeight: "600",
                             whiteSpace: "nowrap" });
    const filter = document.createElement("input");
    filter.type = "search";
    filter.placeholder = "filter…";
    Object.assign(filter.style, {
        flex: "1", minWidth: "0", background: PAL.rest, color: PAL.text,
        border: "1px solid " + PAL.edge, borderRadius: "4px",
        padding: "4px 8px", font: "12px/18px sans-serif",
    });
    const count = document.createElement("span");
    count.style.color = PAL.sub;
    count.style.whiteSpace = "nowrap";
    const clearBtn = mkBtn("clear thumbnails",
        "Delete " + folder + "/.thumbs. Thumbnails are remade as you "
        + "scroll; use it if any look wrong.");
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "×";
    closeBtn.title = "Close (Esc)";
    Object.assign(closeBtn.style, {
        background: "none", color: FG, border: "none", cursor: "pointer",
        font: "20px/20px sans-serif", padding: "0 4px",
    });
    head.append(h, filter, count);
    if (folder) head.append(clearBtn);
    head.append(closeBtn);

    const info = document.createElement("div");
    Object.assign(info.style, { display: "flex", gap: "10px",
                                justifyContent: "space-between" });
    const hint = document.createElement("span");
    hint.textContent = "click adds to the end of the timeline · "
        + "shift-click adds and keeps this open · arrows + Enter · "
        + "🗑 or Delete removes · Esc closes";
    hint.style.color = PAL.sub;
    const status = document.createElement("span");
    status.style.whiteSpace = "nowrap";
    info.append(hint, status);

    const grid = document.createElement("div");
    Object.assign(grid.style, {
        flex: "1", overflowY: "auto", display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(168px, 1fr))",
        gap: "10px", alignContent: "start", paddingRight: "4px",
    });
    panel.append(head, info, grid);
    overlay.appendChild(panel);

    let all = clips.slice();
    let shown = [];
    let tiles = [];
    let cursor = -1;
    let open = true;
    const metas = new Map();        // clip -> header | null, for this open
    let hoverTimer = 0;
    let hoverVid = null;
    let confirming = null;          // the open delete dialog's answer fn

    function say(text, error = false) {
        status.textContent = text;
        status.style.color = error ? "#de5b5b" : PAL.sub;
    }

    function stopHover() {
        clearTimeout(hoverTimer);
        if (hoverVid) {
            hoverVid.pause();
            hoverVid.removeAttribute("src");
            hoverVid.load();
            hoverVid.remove();
            hoverVid = null;
        }
    }

    function showMeta(t, meta) {
        if (meta) {
            t.badge.textContent = "mctx";
            t.badge.title = metaTitle(meta);
            t.badge.style.display = "block";
            const frames = Number(meta.delivered_frames);
            const fps = Number(meta.fps);
            if (frames && fps) t.dur.textContent = seconds(frames / fps);
        }
    }

    // a tile in view gets its thumbnail and its sidecar header (a ranged
    // read of a few KB); off-screen tiles ask for nothing
    const seen = new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (!e.isIntersecting) continue;
            seen.unobserve(e.target);
            const t = tiles.find((x) => x.el === e.target);
            if (!t) continue;
            t.img.src = thumbURL(t.clip);
            if (metas.has(t.clip)) {
                showMeta(t, metas.get(t.clip));
                continue;
            }
            sidecarMeta(t.clip).catch(() => null).then((meta) => {
                metas.set(t.clip, meta);
                if (open) showMeta(t, meta);
            });
        }
    }, { root: grid, rootMargin: "300px 0px" });

    function makeTile(clip, k) {
        const el = document.createElement("div");
        const slash = clip.lastIndexOf("/");
        el.title = clip;
        Object.assign(el.style, {
            borderRadius: "5px", padding: "4px", cursor: "pointer",
            border: "2px solid transparent", minWidth: "0",
        });
        const frame = document.createElement("div");
        Object.assign(frame.style, {
            position: "relative", aspectRatio: "16 / 9",
            background: "#000", borderRadius: "3px", overflow: "hidden",
        });
        const img = document.createElement("img");
        img.alt = "";
        img.draggable = false;
        Object.assign(img.style, { width: "100%", height: "100%",
                                   objectFit: "contain", display: "block" });
        img.addEventListener("error", () => {
            img.remove();
            const n = document.createElement("div");
            n.textContent = "no preview";
            Object.assign(n.style, { color: "#888", position: "absolute",
                                     inset: "0", display: "flex",
                                     alignItems: "center",
                                     justifyContent: "center" });
            frame.prepend(n);
        });
        const badge = document.createElement("div");
        Object.assign(badge.style, {
            display: "none", position: "absolute", top: "4px", left: "4px",
            background: PAL.active, color: PAL.activeText,
            borderRadius: "3px", padding: "0 5px", font: "10px/16px sans-serif",
        });
        const dur = document.createElement("div");
        Object.assign(dur.style, {
            position: "absolute", right: "4px", bottom: "4px",
            background: "rgba(0,0,0,0.65)", color: "#eee",
            borderRadius: "3px", padding: "0 5px", font: "10px/16px sans-serif",
        });
        const del = document.createElement("button");
        del.textContent = "🗑";
        del.title = "Delete this video and its .safetensors files";
        Object.assign(del.style, {
            display: "none", position: "absolute", top: "4px", right: "4px",
            background: "rgba(0,0,0,0.65)", color: "#eee", border: "none",
            borderRadius: "3px", padding: "0 5px", cursor: "pointer",
            font: "12px/18px sans-serif",
        });
        frame.append(img, badge, dur, del);
        const name = document.createElement("div");
        name.textContent = clip.slice(slash + 1);
        const dir = document.createElement("div");
        dir.textContent = slash >= 0 ? clip.slice(0, slash) : "output";
        for (const [d, colour] of [[name, FG], [dir, PAL.sub]]) {
            Object.assign(d.style, { color: colour, whiteSpace: "nowrap",
                                     overflow: "hidden",
                                     textOverflow: "ellipsis" });
        }
        name.style.marginTop = "4px";
        el.append(frame, name, dir);
        const t = { el, img, badge, dur, clip };

        el.addEventListener("mouseenter", () => {
            setCursor(k, false);
            del.style.display = "block";
            stopHover();
            hoverTimer = setTimeout(() => {
                const v = document.createElement("video");
                v.muted = true;
                v.loop = true;
                v.playsInline = true;
                v.autoplay = true;
                Object.assign(v.style, { position: "absolute", inset: "0",
                                         width: "100%", height: "100%",
                                         objectFit: "contain",
                                         background: "#000" });
                v.addEventListener("loadedmetadata", () => {
                    if (!dur.textContent && isFinite(v.duration)) {
                        dur.textContent = seconds(v.duration);
                    }
                });
                v.src = videoURL(clip);
                frame.insertBefore(v, badge);
                hoverVid = v;
            }, HOVER_MS);
        });
        el.addEventListener("mouseleave", () => {
            del.style.display = "none";
            stopHover();
        });
        el.addEventListener("click", (ev) => pick(k, ev.shiftKey));
        del.addEventListener("click", (ev) => {
            ev.stopPropagation();
            void askDelete(t);
        });
        return t;
    }

    function setCursor(k, scroll = true) {
        if (tiles[cursor]) {
            tiles[cursor].el.style.borderColor = "transparent";
        }
        cursor = k;
        if (tiles[cursor]) {
            tiles[cursor].el.style.borderColor = PAL.active;
            if (scroll) tiles[cursor].el.scrollIntoView({ block: "nearest" });
        }
    }

    function render() {
        stopHover();
        seen.disconnect();
        const q = filter.value.trim().toLowerCase();
        shown = all.filter((c) => !q || c.toLowerCase().includes(q));
        tiles = shown.map(makeTile);
        cursor = -1;
        if (tiles.length) {
            grid.replaceChildren(...tiles.map((t) => t.el));
            for (const t of tiles) seen.observe(t.el);
        } else {
            const n = document.createElement("div");
            n.textContent = all.length ? "no clips match the filter"
                : emptyText || "no clips in scope";
            Object.assign(n.style, { color: PAL.sub, padding: "6px" });
            grid.replaceChildren(n);
        }
        count.textContent = shown.length === all.length
            ? all.length + " clips"
            : shown.length + " of " + all.length + " clips";
    }

    function pick(k, keepOpen) {
        const t = tiles[k];
        if (!t) return;
        onPick(t.clip);
        if (!keepOpen) {
            close();
            return;
        }
        // shift-click: say it landed, since the browser stays up
        t.el.style.background = PAL.active;
        setTimeout(() => { t.el.style.background = "none"; }, 250);
    }

    // The delete confirmation, over the grid: what will go (the server's
    // own list, from a dry run) and whether this timeline still uses it.
    function confirmDelete(clip, files, uses) {
        return new Promise((resolve) => {
            const veil = document.createElement("div");
            Object.assign(veil.style, {
                position: "absolute", inset: "0", borderRadius: "8px",
                background: "rgba(0,0,0,0.45)", display: "flex",
                alignItems: "center", justifyContent: "center",
            });
            const box = document.createElement("div");
            Object.assign(box.style, {
                background: BG, color: FG, border: "1px solid " + PAL.edge,
                borderRadius: "8px", boxShadow: "0 8px 30px rgba(0,0,0,0.5)",
                width: "min(480px, 90%)", padding: "14px 16px",
                display: "flex", flexDirection: "column", gap: "10px",
                font: "13px sans-serif",
            });
            const q = document.createElement("div");
            q.textContent = "Delete " + clip.split("/").pop() + "?";
            Object.assign(q.style, { fontSize: "15px", fontWeight: "600" });
            const list = document.createElement("div");
            list.textContent = files.join("\n");
            Object.assign(list.style, {
                whiteSpace: "pre", overflowX: "auto", color: PAL.sub,
                font: "12px/1.5 monospace",
            });
            box.append(q, list);
            if (uses) {
                const warn = document.createElement("div");
                warn.textContent = "⚠ Used " + uses + "× in this timeline: "
                    + (uses === 1 ? "that entry" : "those entries")
                    + " will show as missing.";
                warn.style.color = "#e0a040";
                box.append(warn);
            }
            const note = document.createElement("div");
            note.textContent = "This cannot be undone.";
            note.style.color = PAL.sub;
            const foot = document.createElement("div");
            Object.assign(foot.style, { display: "flex", gap: "10px",
                                        justifyContent: "flex-end" });
            const noBtn = mkBtn("Cancel", "Esc");
            const yesBtn = mkBtn("Delete", "Enter");
            Object.assign(yesBtn.style, { background: "#c0392b",
                                          color: "#fff",
                                          borderColor: "transparent" });
            foot.append(noBtn, yesBtn);
            box.append(note, foot);
            veil.appendChild(box);
            const done = (answer) => {
                confirming = null;
                veil.remove();
                resolve(answer);
            };
            confirming = done;
            veil.addEventListener("mousedown", (ev) => {
                if (ev.target === veil) done(false);
            });
            noBtn.addEventListener("click", () => done(false));
            yesBtn.addEventListener("click", () => done(true));
            panel.appendChild(veil);
            yesBtn.focus();
        });
    }

    async function askDelete(t) {
        if (!t || confirming) return;
        stopHover();
        let files;
        try {
            files = (await post("/obvpm/h3/delete_take",
                { path: t.clip, folder, dry_run: true })).removed;
        } catch (err) {
            say("cannot delete: " + String(err?.message ?? err).slice(0, 100),
                true);
            return;
        }
        if (!open || !await confirmDelete(t.clip, files, inUse?.(t.clip) || 0)
            || !open) {
            return;
        }
        try {
            await post("/obvpm/h3/delete_take", { path: t.clip, folder });
        } catch (err) {
            say("delete failed: " + String(err?.message ?? err).slice(0, 100),
                true);
            return;
        }
        const k = tiles.indexOf(t);
        all = all.filter((c) => c !== t.clip);
        metas.delete(t.clip);
        render();
        if (k >= 0 && tiles.length) setCursor(Math.min(k, tiles.length - 1));
        say("deleted " + t.clip.split("/").pop());
        onDeleted?.(t.clip);
    }

    async function clearThumbs() {
        try {
            const { cleared } = await post("/obvpm/h3/thumbs/clear",
                                           { folder });
            stamp = Date.now();
            render();
            say(cleared ? "thumbnails cleared; remaking them"
                : "no thumbnails to clear");
        } catch (err) {
            say("clear failed: " + String(err?.message ?? err).slice(0, 100),
                true);
        }
    }

    function close() {
        if (!open) return;
        open = false;
        confirming?.(false);
        stopHover();
        seen.disconnect();
        document.removeEventListener("keydown", onKey, true);
        overlay.remove();
    }

    function onKey(ev) {
        if (confirming) {
            if (ev.key === "Escape" || ev.key === "Enter") {
                ev.preventDefault();
                ev.stopPropagation();
                confirming(ev.key === "Enter");
            }
            return;
        }
        const cols = getComputedStyle(grid).gridTemplateColumns
            .split(" ").length || 1;
        const inFilter = ev.target === filter;
        let to = null;
        if (ev.key === "Escape") {
            close();
        } else if (ev.key === "Enter") {
            pick(cursor >= 0 ? cursor : 0, ev.shiftKey);
        } else if (ev.key === "ArrowDown") {
            to = cursor < 0 ? 0 : cursor + cols;
        } else if (ev.key === "ArrowUp") {
            to = cursor - cols;
        } else if (ev.key === "ArrowRight" && !inFilter) {
            to = cursor + 1;
        } else if (ev.key === "ArrowLeft" && !inFilter) {
            to = cursor - 1;
        } else if (ev.key === "Delete" && (!inFilter || !filter.value)) {
            // in a filter with text, Delete edits the text
            void askDelete(tiles[cursor]);
        } else {
            return;     // typing in the filter
        }
        ev.preventDefault();
        ev.stopPropagation();
        if (to !== null && tiles.length) {
            setCursor(Math.max(0, Math.min(tiles.length - 1, to)));
        }
    }

    filter.addEventListener("input", render);
    clearBtn.addEventListener("click", () => void clearThumbs());
    closeBtn.addEventListener("click", close);
    overlay.addEventListener("mousedown", (ev) => {
        if (ev.target === overlay) close();
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    render();
    filter.focus();

    // the list handed in may be stale (takes saved since page load):
    // swap in the fresh one if the browser is still up
    refresh?.().then((fresh) => {
        if (!open || !fresh) return;
        if (fresh.length === all.length
            && fresh.every((c, k) => c === all[k])) return;
        all = fresh;
        render();
    }, () => {});
    // thumbnails of videos removed outside the browser: once per folder
    // per page load, in the background
    if (folder && !pruned.has(folder)) {
        pruned.add(folder);
        post("/obvpm/h3/thumbs/prune", { folder }).catch(() => {});
    }

    return { close };
}
