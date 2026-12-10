// Visionneuse des documents du coffre (PDF, photos, QR codes), affichée au-dessus de toute l'app.
// - Les PDF sont dessinés page par page par pdf.js (fiable sur iPhone, même dans l'app installée).
// - Une croix toujours visible en haut, et le geste « retour » du téléphone referme la visionneuse.
// - Zoom : pincer avec deux doigts, toucher deux fois, ou boutons − / +.
import { html, render, useEffect, useRef, useState } from '../../vendor/preact.js';
import { Icon } from './components.js';

const PDFJS = new URL('../../vendor/pdfjs/', import.meta.url).href;
let pdfjsP = null;
const loadPdfjs = () =>
  (pdfjsP ||= import('../../vendor/pdfjs/pdf.min.mjs')
    .then((m) => {
      m.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
      return m;
    })
    .catch((e) => {
      pdfjsP = null;
      throw e;
    }));

const MIN_Z = 1;
const MAX_Z = 4;
const clampZ = (z) => Math.min(MAX_Z, Math.max(MIN_Z, z));
const toBlob = (canvas) => new Promise((r) => canvas.toBlob(r, 'image/png'));

// Chaque page devient une image : léger en mémoire (pas de dizaines de canvas sur iPhone) et net au zoom.
async function renderPdf(blob, width, onPage, isCancelled) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    standardFontDataUrl: `${PDFJS}standard_fonts/`,
    cMapUrl: `${PDFJS}cmaps/`,
    cMapPacked: true,
    wasmUrl: `${PDFJS}wasm/`,
    isEvalSupported: false,
    verbosity: 0,
  });
  const pdf = await task.promise;
  try {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    for (let n = 1; n <= pdf.numPages; n++) {
      if (isCancelled()) return;
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      // Assez de pixels pour zoomer ×2 sans flou, sans dépasser les limites des canvas d'iOS.
      let scale = Math.min(4096, width * dpr * 2) / base.width;
      const px = base.width * base.height * scale * scale;
      if (px > 14e6) scale *= Math.sqrt(14e6 / px);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      await page.render({ canvas, viewport: vp, background: '#ffffff' }).promise;
      const img = await toBlob(canvas);
      canvas.width = canvas.height = 0; // libère la mémoire tout de suite (iOS)
      page.cleanup();
      if (isCancelled()) return;
      onPage({ url: URL.createObjectURL(img), ratio: vp.height / vp.width }, pdf.numPages);
    }
  } finally {
    pdf.destroy();
  }
}

function DocViewer({ doc, onClose }) {
  const zone = useRef(null);
  const inner = useRef(null);
  const zoomRef = useRef(1);
  const [zoom, setZoomState] = useState(1);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState('');
  const [pages, setPages] = useState([]);
  const [total, setTotal] = useState(0);
  const [file, setFile] = useState(null);
  const [current, setCurrent] = useState(1);

  // Applique le zoom directement (fluide pendant le pincement) en gardant le point visé sous les doigts.
  const applyZoom = (z, cx, cy) => {
    const el = zone.current;
    const box = inner.current;
    if (!el || !box) return;
    z = clampZ(z);
    const old = zoomRef.current;
    if (cx == null) {
      cx = el.clientWidth / 2;
      cy = el.clientHeight / 2;
    }
    const x = (el.scrollLeft + cx) / old;
    const y = (el.scrollTop + cy) / old;
    zoomRef.current = z;
    box.style.width = `${z * 100}%`;
    el.scrollLeft = x * z - cx;
    el.scrollTop = y * z - cy;
  };
  const setZoom = (z, cx, cy) => {
    applyZoom(z, cx, cy);
    setZoomState(zoomRef.current);
  };

  // Chargement : déchiffrement puis rendu.
  useEffect(() => {
    let cancelled = false;
    const urls = [];
    (async () => {
      try {
        const src = await doc.load();
        const blob = src instanceof Blob ? src : await (await fetch(src)).blob();
        if (typeof src === 'string') URL.revokeObjectURL(src);
        if (cancelled) return;
        setFile(blob);
        if (doc.isPdf || blob.type === 'application/pdf') {
          const width = zone.current?.clientWidth || window.innerWidth;
          await renderPdf(
            blob,
            width,
            (p, n) => {
              urls.push(p.url);
              setTotal(n);
              setPages((l) => [...l, p]);
              setStatus('ready');
            },
            () => cancelled
          );
        } else {
          const url = URL.createObjectURL(blob);
          urls.push(url);
          setPages([{ url }]);
          setTotal(1);
        }
        if (!cancelled) setStatus('ready');
      } catch (e) {
        console.warn('Visionneuse', e);
        if (cancelled) return;
        setError(e?.name === 'PasswordException' ? 'Ce PDF est protégé par un mot de passe.' : "Ce document n'a pas pu être affiché ici.");
        setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  // Pincer pour zoomer, toucher deux fois pour zoomer / dézoomer (le zoom natif est coupé dans l'app).
  useEffect(() => {
    const el = zone.current;
    if (!el) return undefined;
    let pinch = null;
    let lastTap = 0;
    const mid = (t) => {
      const r = el.getBoundingClientRect();
      return [(t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top];
    };
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const start = (e) => {
      if (e.touches.length === 2) {
        pinch = { d: dist(e.touches), z: zoomRef.current };
        e.preventDefault();
      }
    };
    const move = (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const [cx, cy] = mid(e.touches);
      applyZoom(pinch.z * (dist(e.touches) / pinch.d), cx, cy);
    };
    const end = (e) => {
      if (pinch) {
        if (e.touches.length < 2) {
          pinch = null;
          setZoomState(zoomRef.current);
        }
        return;
      }
      if (e.changedTouches.length !== 1 || e.touches.length) return;
      const now = Date.now();
      if (now - lastTap < 300) {
        const t = e.changedTouches[0];
        const r = el.getBoundingClientRect();
        setZoom(zoomRef.current > 1.05 ? 1 : 2.5, t.clientX - r.left, t.clientY - r.top);
        lastTap = 0;
        e.preventDefault();
      } else lastTap = now;
    };
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end, { passive: false });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
    };
  }, []);

  // Numéro de la page affichée.
  const onScroll = () => {
    const el = zone.current;
    const imgs = inner.current?.querySelectorAll('img');
    if (!el || !imgs?.length) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    let n = 1;
    imgs.forEach((im, i) => im.offsetTop <= mid && (n = i + 1));
    setCurrent(n);
  };

  const share = async () => {
    if (!file) return;
    const ext = (file.type.split('/')[1] || 'bin').replace('jpeg', 'jpg');
    const name = `${(doc.title || 'document').replace(/[\\/:*?"<>|]+/g, ' ').trim()}.${ext}`;
    const f = new File([file], name, { type: file.type });
    try {
      if (navigator.canShare?.({ files: [f] })) return await navigator.share({ files: [f], title: doc.title });
    } catch (e) {
      if (e?.name === 'AbortError') return;
    }
    // Sans partage : téléchargement direct (ordinateur).
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  };

  const isImage = !doc.isPdf && file?.type !== 'application/pdf';
  return html`<div class=${`dviewer ${isImage ? 'is-image' : ''}`} role="dialog" aria-modal="true" aria-label=${doc.title}>
    <div class="dv-top">
      <div class="dv-title">
        <div>${doc.title || 'Document'}</div>
        ${total > 1 ? html`<small>Page ${current} / ${total}${status === 'ready' && pages.length < total ? ' · chargement…' : ''}</small>` : null}
      </div>
      <button class="dv-close" onClick=${onClose} aria-label="Fermer"><${Icon} name="xmark" /></button>
    </div>

    <div class="dv-zone" ref=${zone} onScroll=${onScroll}>
      <div class="dv-pages" ref=${inner}>
        ${pages.map((p, i) => html`<img src=${p.url} alt=${total > 1 ? `Page ${i + 1}` : doc.title} style=${p.ratio ? `aspect-ratio:${1 / p.ratio}` : ''} draggable="false" />`)}
      </div>
      ${status === 'loading'
        ? html`<div class="dv-state"><div class="spinner"></div><div>${doc.isPdf ? 'Ouverture du PDF…' : 'Ouverture…'}</div></div>`
        : null}
      ${status === 'error'
        ? html`<div class="dv-state">
            <div style="font-size:40px;color:var(--cyan)"><${Icon} name="file-circle-exclamation" /></div>
            <div class="bold">${error}</div>
            ${file ? html`<div class="small" style="opacity:.8">Vous pouvez l'ouvrir dans une autre app (Fichiers, Livres…).</div>` : null}
            ${file ? html`<button class="btn accent" style="max-width:280px" onClick=${share}><${Icon} name="arrow-up-from-bracket" />Ouvrir avec…</button>` : null}
            <button class="btn ghost" style="max-width:280px" onClick=${onClose}><${Icon} name="xmark" />Fermer</button>
          </div>`
        : null}
    </div>

    ${isImage && status === 'ready' ? html`<div class="dv-tip"><${Icon} name="sun" /> Montez la luminosité pour scanner le QR code.</div>` : null}
    <div class="dv-bar">
      <button class="dv-btn" disabled=${zoom <= MIN_Z} onClick=${() => setZoom(zoomRef.current - 0.5)} aria-label="Dézoomer"><${Icon} name="magnifying-glass-minus" /></button>
      <button class="dv-btn dv-pct" onClick=${() => setZoom(1)} aria-label="Taille normale">${Math.round(zoom * 100)} %</button>
      <button class="dv-btn" disabled=${zoom >= MAX_Z} onClick=${() => setZoom(zoomRef.current + 0.5)} aria-label="Zoomer"><${Icon} name="magnifying-glass-plus" /></button>
      <button class="dv-btn dv-share" disabled=${!file} onClick=${share}><${Icon} name="arrow-up-from-bracket" />Partager</button>
      <button class="dv-btn dv-done" onClick=${onClose}>Fermer</button>
    </div>
  </div>`;
}

// Ouvre la visionneuse. doc = { title, isPdf, isImage, load: () => Promise<Blob | URL de blob> }.
// Ajoute une étape dans l'historique : le geste / bouton « retour » du téléphone la referme.
let closeCurrent = null;
export function openDoc(doc) {
  closeCurrent?.();
  const host = document.createElement('div');
  document.body.appendChild(host);
  let done = false;
  const unmount = () => {
    if (done) return;
    done = true;
    closeCurrent = null;
    window.removeEventListener('popstate', onPop);
    window.removeEventListener('hashchange', onPop);
    window.removeEventListener('keydown', onKey);
    render(null, host);
    host.remove();
  };
  const onPop = () => unmount();
  const onKey = (e) => e.key === 'Escape' && close();
  const close = () => {
    if (done) return;
    // On retire l'étape ajoutée à l'ouverture : popstate referme ensuite la visionneuse.
    if (history.state?.cdvDoc) history.back();
    else unmount();
    setTimeout(unmount, 400); // filet de sécurité si l'historique ne répond pas
  };
  closeCurrent = unmount;
  history.pushState({ cdvDoc: true }, '');
  window.addEventListener('popstate', onPop);
  window.addEventListener('hashchange', onPop);
  window.addEventListener('keydown', onKey);
  render(html`<${DocViewer} doc=${doc} onClose=${close} />`, host);
  return close;
}
